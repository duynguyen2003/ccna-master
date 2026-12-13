const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '../../..');
const image = process.env.AI_PRODUCTION_TEST_IMAGE || 'ccna-ai-production:local-check';
const frontendImage =
  process.env.AI_PRODUCTION_TEST_FRONTEND_IMAGE ?? 'ccna-ai-frontend:local-check';
const nonce = crypto.randomBytes(6).toString('hex');
const prefix = 'ccna-ai-qa-' + nonce;
const network = prefix + '-network',
  database = prefix + '-db',
  apiOnly = prefix + '-api',
  app = prefix + '-app';
const dir = path.join(root, '.tmp', 'ai-production-docker-' + nonce);
fs.mkdirSync(path.dirname(dir), { recursive: true });
fs.mkdirSync(dir);
const created = [];
const envFiles = [];
let networkMade = false;
function docker(args) {
  return execFileSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function envFile(name, values) {
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    Object.entries(values)
      .map(([k, v]) => k + '=' + v)
      .join('\n') + '\n',
    { mode: 0o600, flag: 'wx' }
  );
  envFiles.push(file);
  return file;
}
async function waitForReadiness(container, ...urls) {
  const probe =
    'Promise.all(process.argv.slice(1).map(async u=>{const r=await fetch(u);return {status:r.status,body:await r.json()}})).then(x=>{console.log(JSON.stringify(x));if(x.some(r=>r.status!==200))process.exitCode=1}).catch(()=>process.exitCode=1)';
  for (let i = 0; i < 45; i++) {
    try {
      return JSON.parse(docker(['exec', container, 'node', '-e', probe, ...urls]));
    } catch {
      await delay(1000);
    }
  }
  throw new Error('QA service readiness failed: ' + container);
}
// OPS-01: provider keys and runtime secrets must arrive only at run time,
// never in an image layer, the image config or the browser bundle.
const SECRET_NAMES = [
  'GEMINI_API_KEY',
  'AI_SERVICE_SECRET',
  'AI_OWNER_SECRET',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'DATABASE_URL',
  'LAB_AI_KEY',
];
const KEY_PATTERN = 'AIza[0-9A-Za-z_-]{30,}';
function scanImages() {
  const env = JSON.parse(docker(['image', 'inspect', '--format', '{{json .Config.Env}}', image]));
  const baked = (env || []).filter((entry) => SECRET_NAMES.includes(entry.split('=')[0]));
  if (baked.length)
    throw new Error(
      'Secret variable baked into image config: ' + baked.map((e) => e.split('=')[0])
    );
  const history = docker(['history', '--no-trunc', '--format', '{{.CreatedBy}}', image]);
  if (
    new RegExp(KEY_PATTERN).test(history) ||
    SECRET_NAMES.some((name) => history.includes(name + '='))
  )
    throw new Error('Secret value found in image build history');
  // Walk the application tree (dependencies excluded) for key material and env files.
  const walk =
    "const fs=require('fs'),path=require('path');const re=new RegExp(process.argv[1]);const hits=[];let files=0;" +
    '(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);' +
    "if(e.isDirectory()){if(!['node_modules','.venv','__pycache__'].includes(e.name))w(f);continue}" +
    "if(!e.isFile())continue;files++;if(/^\\.env(\\..*)?$/.test(e.name)&&!e.name.endsWith('.example'))hits.push(f);" +
    "else if(fs.statSync(f).size<2e6&&re.test(fs.readFileSync(f,'latin1')))hits.push(f)}})('/app');" +
    'console.log(JSON.stringify({files,hits}))';
  const tree = JSON.parse(
    docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--entrypoint',
      'node',
      image,
      '-e',
      walk,
      KEY_PATTERN,
    ])
  );
  if (tree.hits.length)
    throw new Error('Key material or env file in image: ' + tree.hits.join(', '));
  let bundle = 'not-checked';
  if (frontendImage) {
    const found = docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--entrypoint',
      'sh',
      frontendImage,
      '-c',
      "grep -rlE '" +
        KEY_PATTERN +
        '|' +
        SECRET_NAMES.join('|') +
        "' /usr/share/nginx/html || true",
    ]);
    if (found) throw new Error('Server secret name or key in frontend bundle: ' + found);
    bundle = 'clean';
  }
  return {
    imageEnv: 'clean',
    history: 'clean',
    appFilesScanned: tree.files,
    frontendBundle: bundle,
  };
}
// OPS-01: when the Python service or the worker dies, the supervisor stops the
// container; the restart policy brings all three processes back. Queued work
// lives in PostgreSQL, so no request is lost (fenced recovery is covered by the
// worker integration tests).
const killer =
  "const fs=require('fs');const n=process.argv[1];let k=0;for(const p of fs.readdirSync('/proc')){" +
  "if(!/^\\d+$/.test(p)||+p===process.pid)continue;let c='';try{c=fs.readFileSync('/proc/'+p+'/cmdline','utf8').split('\\0').join(' ')}catch{continue}" +
  "if(c.includes(n)){process.kill(+p,'SIGKILL');k++}}console.log(k)";
async function restartDrill(container, needle, urls) {
  const before = Number(docker(['inspect', '--format', '{{.RestartCount}}', container]));
  if (Number(docker(['exec', container, 'node', '-e', killer, '--', needle])) < 1)
    throw new Error('Drill found no process: ' + needle);
  let count = before;
  for (let i = 0; i < 60 && count === before; i++) {
    await delay(1000);
    count = Number(docker(['inspect', '--format', '{{.RestartCount}}', container]));
  }
  if (count === before) throw new Error('Container did not restart after losing ' + needle);
  await waitForReadiness(container, ...urls);
  let health;
  for (let i = 0; i < 30; i++) {
    health = docker(['inspect', '--format', '{{.State.Health.Status}}', container]);
    if (health === 'healthy') break;
    await delay(1000);
  }
  if (health !== 'healthy') throw new Error('Not healthy after restart: ' + needle);
  const processes = docker(['top', container, '-eo', 'pid,args']);
  for (const name of ['Server.js', 'aiWorker.js', '-m app'])
    if (!processes.includes(name)) throw new Error('Missing ' + name + ' after restart: ' + needle);
  return { killed: needle, restarts: count - before, health };
}
async function main() {
  const secrets = scanImages();
  const password = crypto.randomBytes(24).toString('hex');
  const dbEnv = envFile('database.env', {
    POSTGRES_USER: 'ai_qa',
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: 'ai_production_smoke',
  });
  const appEnv = envFile('application.env', {
    NODE_ENV: 'production',
    PORT: 10000,
    DATABASE_URL: `postgresql://ai_qa:${password}@ai-db:5432/ai_production_smoke`,
    FRONTEND_URL: 'https://frontend.example.invalid',
    CORS_ORIGIN: 'https://frontend.example.invalid',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
    AI_PRODUCTION_ENABLED: 'true',
    AI_ENVIRONMENT: 'production',
    AI_WORKER_MODE: 'production-gemini',
    AI_RELEASE_SHA: 'a'.repeat(40),
    AI_RECOVERY_EPOCH: 'qa_' + nonce,
    AI_SERVICE_SECRET: crypto.randomBytes(32).toString('hex'),
    AI_OWNER_SECRET: crypto.randomBytes(32).toString('hex'),
    GEMINI_MODEL: 'gemini-3.5-flash-lite',
    GEMINI_API_KEY: 'synthetic-never-used-policy-remains-disabled',
    LAB_AI_MODE: 'deterministic',
    AI_STATUS_STREAM_ENABLED: 'true',
  });
  docker(['network', 'create', '--label', 'netmaster.qa=' + nonce, network]);
  networkMade = true;
  docker([
    'run',
    '-d',
    '--name',
    database,
    '--network',
    network,
    '--network-alias',
    'ai-db',
    '--label',
    'netmaster.qa=' + nonce,
    '--env-file',
    dbEnv,
    'postgres:16-alpine',
  ]);
  created.push(database);
  let ready = false;
  for (let i = 0; i < 30; i++) {
    try {
      docker(['exec', database, 'pg_isready', '-U', 'ai_qa', '-d', 'ai_production_smoke']);
      ready = true;
      break;
    } catch {
      await delay(1000);
    }
  }
  if (!ready) throw new Error('QA PostgreSQL not ready');
  docker(['run', '--rm', '--network', network, '--env-file', appEnv, image, 'pnpm', 'db:deploy']);
  function startApp(name, enabled) {
    docker([
      'run',
      '-d',
      '--restart',
      'on-failure:5',
      '--memory',
      '1g',
      '--cpus',
      '1',
      '--name',
      name,
      '--network',
      network,
      '--label',
      'netmaster.qa=' + nonce,
      '--env-file',
      appEnv,
      '-e',
      'AI_PRODUCTION_ENABLED=' + enabled,
      image,
    ]);
    created.push(name);
  }
  const apiUrl = 'http://127.0.0.1:10000/api/health/ready';
  startApp(apiOnly, false);
  const [apiOnlyStatus] = await waitForReadiness(apiOnly, apiUrl);
  const apiOnlyProcesses = docker(['top', apiOnly, '-eo', 'pid,args']);
  if (/aiWorker\.js|-m app/.test(apiOnlyProcesses))
    throw new Error('AI processes started with AI_PRODUCTION_ENABLED=false');
  docker(['stop', apiOnly]);

  startApp(app, true);
  const statuses = await waitForReadiness(app, apiUrl, 'http://127.0.0.1:8001/health/ready');
  await delay(2500);
  const processes = docker(['top', app, '-eo', 'pid,args']);
  for (const needle of ['Server.js', 'aiWorker.js', '-m app'])
    if (!processes.includes(needle)) throw new Error('Missing process: ' + needle);
  if (!docker(['logs', app]).includes('ai.sweeper.started'))
    throw new Error('Inline sweeper not started');
  const policy = JSON.parse(
    docker(['exec', app, 'node', 'src/agent/scripts/production-policy.cjs', '--status'])
  );
  if (policy.policy !== null || !policy.productionRuntimeEnabled)
    throw new Error('Unexpected QA admission policy');
  let health;
  for (let i = 0; i < 20; i++) {
    health = docker(['inspect', '--format', '{{.State.Health.Status}}', app]);
    if (health === 'healthy') break;
    await delay(1000);
  }
  if (health !== 'healthy') throw new Error('Container healthcheck did not use the assigned PORT');
  const memory = docker(['stats', '--no-stream', '--format', '{{.MemUsage}}', app]);
  const pythonUrl = 'http://127.0.0.1:8001/health/ready';
  const drills = [];
  for (const needle of ['aiWorker.js', '-m app'])
    drills.push(await restartDrill(app, needle, [apiUrl, pythonUrl]));
  const result = {
    apiPort: 10000,
    health,
    api: statuses[0].status,
    apiOnly: apiOnlyStatus.status,
    python: statuses[1].status,
    processes: { api: true, python: true, worker: true, sweeper: 'inline' },
    policy: policy.policy,
    productionRuntimeEnabled: policy.productionRuntimeEnabled,
    providerCalls: 0,
    memoryAtIdle: memory,
    limits: { memory: '1g', cpus: 1 },
    secrets,
    restartDrills: drills,
  };
  fs.writeFileSync(
    path.join(root, '.tmp/ai-production-docker-result.json'),
    JSON.stringify(result, null, 2)
  );
  console.log(JSON.stringify(result));
}
main()
  .catch((e) => {
    console.error('Production Docker smoke failed:', e.message);
    process.exitCode = 1;
    for (const container of [apiOnly, app]) {
      try {
        console.error(docker(['logs', '--tail', '45', container]));
      } catch {}
    }
  })
  .finally(() => {
    for (const name of created.reverse()) {
      try {
        const label = docker([
          'inspect',
          '--format',
          '{{index .Config.Labels "netmaster.qa"}}',
          name,
        ]);
        if (label !== nonce) throw new Error('QA container ownership changed');
        docker(['rm', '-f', '-v', name]);
      } catch (e) {
        console.error('QA cleanup:', e.message);
        process.exitCode = 1;
      }
    }
    if (networkMade) {
      try {
        docker(['network', 'rm', network]);
      } catch {
        console.error('QA cleanup: owned network could not be removed');
        process.exitCode = 1;
      }
    }
    try {
      for (const file of envFiles) fs.unlinkSync(file);
      fs.rmdirSync(dir);
    } catch {
      console.error('QA cleanup: owned fixture files could not be removed');
      process.exitCode = 1;
    }
  });
