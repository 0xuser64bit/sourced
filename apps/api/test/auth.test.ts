import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withUser } from "../src/db/tx.js";
import { ORIGIN, createTestApp, signUp, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(() => t.reset());
afterAll(() => t.close());

describe("auth", () => {
  it("signs up, keeps the session, and logs out", async () => {
    const { agent, user } = await signUp(t.app, "Ada@Example.com");
    expect(user.email).toBe("ada@example.com");

    const me = await agent.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(user.id);

    expect((await agent.post("/api/auth/logout").set("Origin", ORIGIN)).status).toBe(204);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("sets an httpOnly, SameSite=Lax session cookie", async () => {
    const res = await request(t.app)
      .post("/api/auth/signup")
      .set("Origin", ORIGIN)
      .send({ email: "c@example.com", password: "correct horse battery" });
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/sourced_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
  });

  it("clears a session cookie that no longer matches a session", async () => {
    const res = await request(t.app)
      .get("/api/auth/me")
      .set("Cookie", "sourced_session=stale-token");
    expect(res.status).toBe(401);
    expect(String(res.headers["set-cookie"])).toMatch(
      /sourced_session=;.*Expires=Thu, 01 Jan 1970/,
    );
  });

  it("rejects a duplicate email regardless of case", async () => {
    await signUp(t.app, "dup@example.com");
    const res = await request(t.app)
      .post("/api/auth/signup")
      .set("Origin", ORIGIN)
      .send({ email: "DUP@example.com", password: "another long password" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("validates input with field-level messages", async () => {
    const res = await request(t.app)
      .post("/api/auth/signup")
      .set("Origin", ORIGIN)
      .send({ email: "not-an-email", password: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields).toHaveProperty("email");
    expect(res.body.error.details.fields).toHaveProperty("password");
  });

  it("logs in with the right password only, with the same message for unknown emails", async () => {
    await signUp(t.app, "login@example.com", "correct horse battery");
    const wrong = await request(t.app)
      .post("/api/auth/login")
      .set("Origin", ORIGIN)
      .send({ email: "login@example.com", password: "wrong password!!" });
    const unknown = await request(t.app)
      .post("/api/auth/login")
      .set("Origin", ORIGIN)
      .send({ email: "nobody@example.com", password: "wrong password!!" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);

    const ok = await request(t.app)
      .post("/api/auth/login")
      .set("Origin", ORIGIN)
      .send({ email: "LOGIN@example.com", password: "correct horse battery" });
    expect(ok.status).toBe(200);
  });

  it("blocks state-changing requests from other origins", async () => {
    const res = await request(t.app)
      .post("/api/auth/signup")
      .set("Origin", "https://evil.example")
      .send({ email: "x@example.com", password: "correct horse battery" });
    expect(res.status).toBe(403);
  });

  it("deletes the account and all of its data", async () => {
    const { agent, user } = await signUp(t.app, "leaving@example.com");
    await withUser(t.ctx.pool, user.id, (db) =>
      db.query("INSERT INTO conversations (user_id, title) VALUES ($1, 'secret plans')", [user.id]),
    );

    const wrongPw = await agent
      .delete("/api/auth/account")
      .set("Origin", ORIGIN)
      .send({ password: "nope" });
    expect(wrongPw.status).toBe(401);

    const res = await agent
      .delete("/api/auth/account")
      .set("Origin", ORIGIN)
      .send({ password: "correct horse battery" });
    expect(res.status).toBe(204);

    const users = await t.ctx.pool.query("SELECT 1 FROM users WHERE id = $1", [user.id]);
    expect(users.rowCount).toBe(0);
    const convs = await withUser(t.ctx.pool, user.id, (db) =>
      db.query("SELECT 1 FROM conversations"),
    );
    expect(convs.rowCount).toBe(0);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });
});

describe("row-level security", () => {
  it("hides one user's rows from another even without a WHERE clause", async () => {
    const a = await signUp(t.app, "a@example.com");
    const b = await signUp(t.app, "b@example.com");
    await withUser(t.ctx.pool, a.user.id, (db) =>
      db.query("INSERT INTO conversations (user_id, title) VALUES ($1, 'A only')", [a.user.id]),
    );

    const seenByB = await withUser(t.ctx.pool, b.user.id, (db) =>
      db.query("SELECT * FROM conversations"),
    );
    expect(seenByB.rowCount).toBe(0);
    const seenWithoutUser = await t.ctx.pool.query("SELECT * FROM conversations");
    expect(seenWithoutUser.rowCount).toBe(0);
  });

  it("refuses to write a row on behalf of another user", async () => {
    const a = await signUp(t.app, "a2@example.com");
    const b = await signUp(t.app, "b2@example.com");
    await expect(
      withUser(t.ctx.pool, b.user.id, (db) =>
        db.query("INSERT INTO conversations (user_id) VALUES ($1)", [a.user.id]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
