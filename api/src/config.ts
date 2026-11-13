export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://assets:assets@localhost:5432/assets',
  jwtSecret: process.env.JWT_SECRET ?? 'change-me-in-production',
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  currency: process.env.DEFAULT_CURRENCY ?? 'INR',
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
};
