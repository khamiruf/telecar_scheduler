import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import worker from "@/worker/index";
import { handleUpdate } from "@/worker/telegram/webhook";
import type { Env } from "@/worker/env";
import { captureTelegram, fakeAI, fakeD1, makeEnv, type SentCall } from "./helpers";

const FATIM = 111;
const SAM = 222;
const MIN = 60;

// SQLite's unixepoch() can't be faked, so times here are relative to the real clock.
let now: number;
let db: DatabaseSync;
let env: Env;
let calls: SentCall[];

beforeEach(() => {
  now = Math.floor(Date.now() / 1000);
  const fake = fakeD1();
  db = fake.db;
  db.exec(`INSERT INTO users (telegram_id, first_name) VALUES (${FATIM}, 'Fatim'), (${SAM}, 'Sam')`);
  env = makeEnv(fake.d1, fakeAI());
  calls = captureTelegram();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function book(userId: number, startsAt: number, endsAt: number) {
  db.prepare("INSERT INTO bookings (user_id, starts_at, ends_at) VALUES (?, ?, ?)").run(userId, startsAt, endsAt);
}

function parkedAt(updatedAt: number) {
  db.prepare("INSERT INTO car_status (id, level, updated_by, updated_at) VALUES (1, '3A', ?, ?)").run(FATIM, updatedAt);
}

async function runCron() {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
  await worker.scheduled({} as ScheduledController, env, ctx);
  await Promise.all(pending);
}

describe("parking prompt when a booking ends", () => {
  it("asks only the booker, only once, and their reply updates the location", async () => {
    book(FATIM, now - 120 * MIN, now - 5 * MIN);
    parkedAt(now - 130 * MIN);
    await runCron();
    await runCron();
    expect(calls).toHaveLength(1);
    expect(calls[0].body.chat_id).toBe(String(FATIM));
    expect(calls[0].body.text).toContain("Where is the car parked?");

    const from = { id: FATIM, first_name: "Fatim" };
    await handleUpdate(
      env,
      { update_id: 1, message: { message_id: 1, from, chat: { id: FATIM, type: "private" }, text: "4B" } },
      "https://app.example",
    );
    expect(db.prepare("SELECT level FROM car_status").get()).toMatchObject({ level: "4B" });
  });

  it("asks after the end even though the start reminder was already sent", async () => {
    book(FATIM, now + 10 * MIN, now + 60 * MIN);
    await runCron();
    expect(calls).toHaveLength(1);
    expect(calls[0].body.text).toContain("Your booking starts at");

    db.prepare("UPDATE bookings SET starts_at = ?, ends_at = ?").run(now - 60 * MIN, now - 5 * MIN);
    await runCron();
    await runCron();
    expect(calls).toHaveLength(2);
    expect(calls[1].body.text).toContain("Where is the car parked?");
  });

  it("asks when no location was ever recorded", async () => {
    book(FATIM, now - 120 * MIN, now - 5 * MIN);
    await runCron();
    expect(calls).toHaveLength(1);
  });

  it("stays quiet while a booking is running, or if it ended long ago", async () => {
    book(FATIM, now - 300 * MIN, now - 90 * MIN);
    book(FATIM, now - 60 * MIN, now + 10 * MIN);
    await runCron();
    expect(calls).toEqual([]);
  });

  it("stays quiet if the location was updated near the end of the booking", async () => {
    book(FATIM, now - 120 * MIN, now - 5 * MIN);
    parkedAt(now - 15 * MIN);
    await runCron();
    expect(calls).toEqual([]);
  });

  it("waits for the last of the booker's back-to-back bookings", async () => {
    book(FATIM, now - 120 * MIN, now - 5 * MIN);
    book(FATIM, now - 5 * MIN, now + 60 * MIN);
    await runCron();
    expect(calls).toEqual([]);
  });

  it("still asks when someone else has the car next", async () => {
    book(FATIM, now - 120 * MIN, now - 5 * MIN);
    book(SAM, now - 5 * MIN, now + 60 * MIN);
    await runCron();
    expect(calls.map((c) => c.body.chat_id)).toEqual([String(FATIM)]);
  });
});
