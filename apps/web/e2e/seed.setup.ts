import { test as setup } from '@playwright/test';
import { closeDb } from '@shiplog/db';
import { resetDb, seedDemo, setupTestDb } from '@shiplog/db/testing';

setup('seed the demo dataset into the test database', async () => {
  const db = await setupTestDb();
  try {
    await resetDb(db);
    await seedDemo(db);
  } finally {
    await closeDb(db);
  }
});
