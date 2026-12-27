const express = require('express');
const { z } = require('zod');
const { VERSION, ErrorStatuses } = require('@ccna/shared/aiLabContract');
const { service } = require('../node/requests');
const { conversationService } = require('../node/conversation');
const { createRequestStreamHub } = require('../node/requestStream');
const { analyticsService } = require('../node/analytics');
module.exports = (prisma, config) => {
  const router = express.Router({ mergeParams: true });
  const api = service(prisma, config);
  const conversation = conversationService(prisma, config);
  const analytics = analyticsService(prisma, config);
  const streams = createRequestStreamHub({
    read: (principal, attemptId, requestId) => api.read(principal, attemptId, 'id', requestId),
  });
  const handle = (fn) => async (req, res) => {
    res.set('X-AI-Contract-Version', VERSION);
    try {
      const data = await fn(req);
      // Old cached browser bundles use strict v1 objects. New fields require explicit opt-in.
      if (req.get('X-AI-Progress') !== '1') {
        delete data.data.progress;
        delete data.data.streaming;
      }
      const pending = ['QUEUED', 'RUNNING'].includes(data.data.status);
      if (pending)
        res.set(
          'Location',
          `/api/lab-attempts/${req.params.attemptId}/ai/requests/${data.data.requestId}`
        );
      res.status(req.method === 'POST' && pending ? 202 : 200).json(data);
    } catch (e) {
      const code = ErrorStatuses[e.code]
        ? e.code
        : e.status === 404
          ? 'AI_RESOURCE_NOT_FOUND'
          : e.status === 400
            ? 'AI_INVALID_REQUEST'
            : 'AI_INTERNAL_ERROR';
      res
        .status(ErrorStatuses[code])
        .json({ contractVersion: VERSION, error: { code, message: code } });
    }
  };
  const uuid = (s) => {
    if (!z.string().uuid().safeParse(s).success)
      throw Object.assign(new Error(), { code: 'AI_INVALID_REQUEST' });
    return s;
  };
  router.post(
    '/requests',
    handle((r) => api.create(r.aiPrincipal, r.params.attemptId, r.body))
  );
  router.get(
    '/requests/by-client-id/:id',
    handle((r) => api.read(r.aiPrincipal, r.params.attemptId, 'clientRequestId', uuid(r.params.id)))
  );
  router.get('/requests/:id/events', async (req, res) => {
    try {
      if (!config.streamEnabled) throw Object.assign(new Error(), { code: 'AI_DISABLED' });
      await streams.attach({
        principal: req.aiPrincipal,
        attemptId: req.params.attemptId,
        requestId: uuid(req.params.id),
        res,
      });
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const code = ErrorStatuses[error.code]
        ? error.code
        : error.status === 401
          ? 'UNAUTHORIZED'
          : 'AI_INTERNAL_ERROR';
      res
        .set('X-AI-Contract-Version', VERSION)
        .status(ErrorStatuses[code])
        .json({ contractVersion: VERSION, error: { code, message: code } });
    }
  });
  router.get(
    '/requests/:id',
    handle((r) => api.read(r.aiPrincipal, r.params.attemptId, 'id', uuid(r.params.id)))
  );
  router.post(
    '/requests/:id/cancel',
    handle((r) => api.cancel(r.aiPrincipal, r.params.attemptId, uuid(r.params.id)))
  );
  router.get(
    '/capabilities',
    handle((r) => api.info(r.aiPrincipal, r.params.attemptId))
  );
  router.get(
    '/quota',
    handle((r) => api.info(r.aiPrincipal, r.params.attemptId, true))
  );
  router.get(
    '/messages',
    handle((r) => conversation.history(r.aiPrincipal, r.params.attemptId, r.query))
  );
  router.post(
    '/messages/:id/feedback',
    handle((r) =>
      conversation.feedback(r.aiPrincipal, r.params.attemptId, uuid(r.params.id), r.body)
    )
  );
  // Funnel events from the browser (panel opened, answer viewed). Deduplicated server side.
  router.post(
    '/events',
    handle((r) => analytics.track(r.aiPrincipal, r.params.attemptId, r.body))
  );
  router.delete(
    '/conversations/:id',
    handle((r) => {
      const body = z
        .object({
          contractVersion: z.literal(VERSION),
          conversationEpoch: z.number().int().nonnegative(),
        })
        .strict()
        .safeParse(r.body);
      if (!body.success) throw Object.assign(new Error(), { code: 'AI_INVALID_REQUEST' });
      return conversation.reset(
        r.aiPrincipal,
        r.params.attemptId,
        uuid(r.params.id),
        body.data.conversationEpoch
      );
    })
  );
  return router;
};
