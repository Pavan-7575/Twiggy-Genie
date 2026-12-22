import 'dotenv/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { disconnectPrisma, getPrisma } from '../src/db/client.js';
import { normalizeAllergens } from '../src/services/guardrails.js';
import { fromPaise, toPaise } from '../src/services/pricing.js';
import { runDataAudit } from './audit-data.js';

const DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../data',
);
const DISH_BATCH_SIZE = 50;

/**
 * Format integer-paise price into a fixed 2-decimal string for Prisma Decimal.
 * @param {number | string} rawPrice
 * @returns {string}
 */
function toDecimalString(rawPrice) {
  return fromPaise(toPaise(rawPrice)).toFixed(2);
}

/**
 * Idempotently seed all 120 restaurants (`R001..R120`) and 3,000 dishes
 * (`D0001..D3000`) into PostgreSQL via Prisma 7, refusing to run if the
 * dataset audit detects corruption.
 */
async function seed() {
  const report = runDataAudit(DATA_DIR);
  if (!report.ok) {
    console.error('Refusing to seed: dataset audit failed with errors:');
    for (const error of report.errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
    return;
  }

  const restaurants = JSON.parse(
    readFileSync(path.join(DATA_DIR, 'restaurants.json'), 'utf8'),
  );
  const dishes = JSON.parse(
    readFileSync(path.join(DATA_DIR, 'dishes.json'), 'utf8'),
  );

  const prisma = getPrisma();
  try {
    console.log(`Seeding ${restaurants.length} restaurants (preserving R001..R120)...`);
    for (let i = 0; i < restaurants.length; i += 20) {
      const chunk = restaurants.slice(i, i + 20);
      await prisma.$transaction(
        chunk.map((r) =>
          prisma.restaurant.upsert({
            where: { id: r.id },
            update: {
              name: r.name,
              city: r.city,
              cuisine: r.cuisine,
              description: r.description,
              lat: r.lat,
              lng: r.lng,
              rating: r.rating,
              openHours: r.open_hours,
              isOpen: r.is_open,
              priceBand: r.price_band,
            },
            create: {
              id: r.id,
              name: r.name,
              city: r.city,
              cuisine: r.cuisine,
              description: r.description,
              lat: r.lat,
              lng: r.lng,
              rating: r.rating,
              openHours: r.open_hours,
              isOpen: r.is_open,
              priceBand: r.price_band,
            },
          }),
        ),
      );
    }

    console.log(`Seeding ${dishes.length} dishes (preserving D0001..D3000)...`);
    for (let i = 0; i < dishes.length; i += DISH_BATCH_SIZE) {
      const chunk = dishes.slice(i, i + DISH_BATCH_SIZE);
      await prisma.$transaction(
        chunk.map((d) => {
          const payload = {
            restaurantId: d.restaurant_id,
            name: d.name,
            vegType: d.veg_type,
            jainFriendly: d.jain_friendly,
            spiceLevel: d.spice_level,
            allergens: normalizeAllergens(d.allergens),
            price: toDecimalString(d.price),
            prepMinutes: d.prep_minutes,
            rating: d.rating,
          };
          return prisma.dish.upsert({
            where: { id: d.id },
            update: payload,
            create: {
              id: d.id,
              ...payload,
            },
          });
        }),
      );
    }

    const [restaurantCount, dishCount] = await Promise.all([
      prisma.restaurant.count(),
      prisma.dish.count(),
    ]);
    console.log(
      `Seed complete. Database now holds ${restaurantCount} restaurants and ${dishCount} dishes.`,
    );
  } finally {
    await disconnectPrisma();
  }
}

seed().catch((error) => {
  console.error('Seed failed:', error);
  process.exitCode = 1;
});
