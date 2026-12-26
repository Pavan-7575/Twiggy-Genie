import 'dotenv/config';
import { defineConfig } from 'prisma/config';

const directUrl =
  process.env.DATABASE_URL_UNPOOLED ||
  (process.env.DIRECT_URL &&
  !process.env.DIRECT_URL.includes('ENDPOINT.REGION.aws.neon.tech')
    ? process.env.DIRECT_URL
    : undefined) ||
  process.env.DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: directUrl,
  },
});
