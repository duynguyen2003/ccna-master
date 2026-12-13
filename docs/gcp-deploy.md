# Triển khai lên Google Cloud

Workflow `.github/workflows/ci-cd.yml` (job `deploy-gcp`) đẩy `main` lên môi trường **production** và `developer` lên **preview**. Mỗi môi trường gồm:

| Thành phần                                                      | Dịch vụ                                             | Tên (preview thêm hậu tố `-preview`)        |
| --------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------- |
| Frontend: Nginx + React build, image target `frontend-cloudrun` | Cloud Run                                           | `netmaster-frontend`                        |
| API: target `backend`, hoặc `backend-ai` khi bật AI             | Cloud Run                                           | `netmaster-backend`                         |
| Migration (`prisma migrate deploy`)                             | Cloud Run Job, chạy trước mỗi lần deploy            | `netmaster-migrate`                         |
| PostgreSQL 16                                                   | Cloud SQL                                           | `netmaster-db`, mỗi môi trường một database |
| File upload (`.pkt`, tài liệu)                                  | Cloud Storage, mount vào `/app/src/storage/uploads` | `<project>-netmaster-uploads`               |
| Mật khẩu, khóa bí mật                                           | Secret Manager                                      | `netmaster-<env>-<TÊN_BIẾN>`                |

Trình duyệt chỉ gọi frontend. Nginx chuyển `/api` và `/uploads` sang backend nên không phát sinh vấn đề CORS. Ảnh vẫn lưu trên Cloudinary nếu đã cấu hình.

## 1. Tạo hạ tầng (chạy một lần)

Chạy trong [Cloud Shell](https://shell.cloud.google.com) hoặc máy đã cài `gcloud`. Thay `PROJECT_ID` bằng project của bạn.

```bash
PROJECT_ID=your-project-id
REGION=asia-southeast1
REPO=duynguyen2003/ccna-master
gcloud config set project "$PROJECT_ID"
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')

gcloud services enable run.googleapis.com sqladmin.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com \
  iamcredentials.googleapis.com storage.googleapis.com

gcloud artifacts repositories create netmaster --repository-format=docker --location="$REGION"
```

### Cloud SQL

Gói `db-f1-micro` nhỏ nhất, khoảng 9–10 USD/tháng, được trừ vào credit dùng thử.

```bash
gcloud sql instances create netmaster-db --database-version=POSTGRES_16 \
  --edition=ENTERPRISE --tier=db-f1-micro --region="$REGION" \
  --storage-size=10 --backup-start-time=18:00
gcloud sql databases create netmastery_db --instance=netmaster-db
gcloud sql databases create netmastery_preview --instance=netmaster-db
DB_PASSWORD=$(openssl rand -hex 24)
gcloud sql users create netmaster --instance=netmaster-db --password="$DB_PASSWORD"
SQL_CONNECTION=$(gcloud sql instances describe netmaster-db --format='value(connectionName)')
```

### Cloud Storage cho file upload

```bash
for env in "" "-preview"; do
  gcloud storage buckets create "gs://$PROJECT_ID-netmaster-uploads$env" \
    --location="$REGION" --uniform-bucket-level-access
done
# Đưa các file mẫu đang có trong repo lên bucket production
gcloud storage cp -r src/storage/uploads/* "gs://$PROJECT_ID-netmaster-uploads/"
```

### Service account

`netmaster-runtime` là tài khoản mà các dịch vụ dùng khi chạy. `netmaster-deployer` là tài khoản mà GitHub Actions dùng để deploy.

```bash
gcloud iam service-accounts create netmaster-runtime
gcloud iam service-accounts create netmaster-deployer
RUNTIME_SA=netmaster-runtime@$PROJECT_ID.iam.gserviceaccount.com
DEPLOYER_SA=netmaster-deployer@$PROJECT_ID.iam.gserviceaccount.com

for role in roles/cloudsql.client roles/secretmanager.secretAccessor; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role="$role"
done
for env in "" "-preview"; do
  gcloud storage buckets add-iam-policy-binding "gs://$PROJECT_ID-netmaster-uploads$env" \
    --member="serviceAccount:$RUNTIME_SA" --role=roles/storage.objectUser
done

for role in roles/run.admin roles/artifactregistry.writer roles/secretmanager.viewer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOYER_SA" --role="$role"
done
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" \
  --member="serviceAccount:$DEPLOYER_SA" --role=roles/iam.serviceAccountUser
```

### Cho GitHub Actions đăng nhập (Workload Identity, không cần file key)

```bash
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc github --location=global \
  --workload-identity-pool=github --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository=='$REPO'"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER_SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO"
echo "WIF provider: projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/github"
```

### Secret Manager

Bắt buộc có `DATABASE_URL` và `JWT_SECRET`. Backend kết nối Cloud SQL qua Unix socket.

```bash
add_secret() { printf '%s' "$3" | gcloud secrets create "netmaster-$1-$2" --data-file=-; }

add_secret production DATABASE_URL "postgresql://netmaster:$DB_PASSWORD@localhost/netmastery_db?host=/cloudsql/$SQL_CONNECTION"
add_secret production JWT_SECRET "$(openssl rand -hex 32)"
add_secret preview DATABASE_URL "postgresql://netmaster:$DB_PASSWORD@localhost/netmastery_preview?host=/cloudsql/$SQL_CONNECTION"
add_secret preview JWT_SECRET "$(openssl rand -hex 32)"
```

Các secret tùy chọn: nếu tạo thì workflow tự gắn vào backend, không tạo thì bỏ qua. Gồm `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `EMAIL_USER`, `EMAIL_PASS`, `LAB_AI_URL`, `LAB_AI_KEY`, `AI_SERVICE_SECRET`, `AI_OWNER_SECRET`, `GEMINI_API_KEY`, `AI_RECOVERY_EPOCH`. Ví dụ:

```bash
add_secret production CLOUDINARY_API_SECRET "giá-trị-thật"
```

Đổi giá trị một secret đã có: `printf '%s' "giá-trị-mới" | gcloud secrets versions add netmaster-production-TÊN --data-file=-`, rồi deploy lại.

## 2. Cấu hình GitHub

Vào **Settings → Environments** và tạo hai môi trường `production` và `preview`. Mỗi môi trường cần:

**Secrets**

| Tên                              | Giá trị                                                 |
| -------------------------------- | ------------------------------------------------------- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Dòng `WIF provider: ...` in ra ở bước trên              |
| `GCP_DEPLOY_SERVICE_ACCOUNT`     | `netmaster-deployer@PROJECT_ID.iam.gserviceaccount.com` |

**Variables**

| Tên                           | Giá trị                                                         |
| ----------------------------- | --------------------------------------------------------------- |
| `GCP_PROJECT_ID`              | `PROJECT_ID`                                                    |
| `GCP_PROJECT_NUMBER`          | `$PROJECT_NUMBER`, dùng để tính sẵn URL frontend                |
| `GCP_SQL_CONNECTION`          | `$SQL_CONNECTION` (`project:region:netmaster-db`)               |
| `GCP_UPLOADS_BUCKET`          | `PROJECT_ID-netmaster-uploads` (preview: `...-uploads-preview`) |
| `GCP_RUNTIME_SERVICE_ACCOUNT` | `netmaster-runtime@PROJECT_ID.iam.gserviceaccount.com`          |

Các biến tùy chọn:

- `GCP_REGION`: mặc định `asia-southeast1`.
- `GCP_ARTIFACT_REPO`: mặc định `netmaster`.
- `APP_URL`: khi dùng tên miền riêng.
- `REACT_APP_GOOGLE_CLIENT_ID`: client ID công khai cho nút đăng nhập Google.
- `EMAIL_SERVICE`, `LAB_AI_MODEL`.
- `BACKEND_TARGET=backend-ai` để chạy trợ lý AI. Chế độ này giữ một instance luôn chạy nên tốn credit hơn. Đi kèm `AI_PRODUCTION_ENABLED` và `GEMINI_MODEL`.
- `TRUST_PROXY`: mặc định `2`, là hai lớp proxy gồm Google front end và Nginx frontend.

Mỗi lần push lên `main` hoặc `developer`, sau khi test qua, job sẽ: build image, chạy migration, deploy backend, deploy frontend, rồi gọi `/api/health/ready`. URL mặc định có dạng `https://netmaster-frontend-<PROJECT_NUMBER>.asia-southeast1.run.app`.

## 3. Chuyển dữ liệu từ database cũ

Nên làm **trước** lần deploy đầu tiên. Nếu database cũ đã có bảng `_prisma_migrations`, migration chỉ áp phần còn thiếu.

```bash
pg_dump --no-owner --no-acl -Fc "URL_DATABASE_CŨ" > netmaster.dump
# Mở kết nối tới Cloud SQL ở cổng 5433: https://cloud.google.com/sql/docs/postgres/sql-proxy
cloud-sql-proxy --port 5433 "$SQL_CONNECTION" &
pg_restore --no-owner --no-acl -d "postgresql://netmaster:$DB_PASSWORD@127.0.0.1:5433/netmastery_db" netmaster.dump
```

Chép cả thư mục `uploads` của server cũ lên bucket: `gcloud storage cp -r <uploads-cũ>/* gs://$PROJECT_ID-netmaster-uploads/`.

## 4. Sau khi deploy

- **Google OAuth:** thêm URL frontend mới vào _Authorized JavaScript origins_ và _redirect URIs_ của OAuth client.
- **Tên miền riêng:** `gcloud beta run domain-mappings create --service netmaster-frontend --domain app.example.com --region asia-southeast1`, rồi đặt biến `APP_URL=https://app.example.com` và deploy lại.
- **Chi phí:** đặt budget alert trong _Billing → Budgets & alerts_. Cloud Run tự tắt khi không có người dùng nên gần như miễn phí, phần tốn tiền chủ yếu là Cloud SQL. Credit dùng thử 300 USD hết hạn sau 90 ngày.
- **Rollback:** `gcloud run services update-traffic netmaster-backend --to-revisions=<revision-cũ>=100 --region asia-southeast1`. Làm tương tự cho frontend. Image cũ phải tương thích với schema hiện tại.
- **Log:** `gcloud run services logs read netmaster-backend --region asia-southeast1`.

Chạy bằng Docker Compose trên máy hoặc VPS vẫn dùng target `frontend` và `docker/nginx.conf` như trước, không thay đổi gì.
