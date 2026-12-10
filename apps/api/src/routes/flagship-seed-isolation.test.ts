import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterAll } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { FLAGSHIP_CHALLENGES } from "../seeds/flagship-challenges.js";
import { getProvisioningHeaders } from "../test-helpers/auth-helper.js";

async function createPilotAuthedOrg(app: any, name: string) {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const orgRes = await app.inject({
    method: "POST",
    url: "/api/v1/organizations",
    headers: getProvisioningHeaders(app),
    payload: {
      name,
      slug: `pilot-org-${unique}`,
      ownerEmail: `owner_${unique}@pilot.test`,
      ownerName: "Pilot Owner",
      plan: "enterprise",
    },
  });
  if (orgRes.statusCode !== 201) {
    throw new Error(`Org creation failed: ${orgRes.statusCode} ${orgRes.body}`);
  }
  const { organization, ownerMember } = orgRes.json();
  const token = app.authService.createMemberToken(ownerMember).token as string;
  return { organization, token };
}

describe("Loop 15.1.0 I-1: External Flagship Seed Loader (FLAGSHIP_SEED_PATH) & Pilot Exclusion", () => {
  const tempFiles: string[] = [];

  afterAll(() => {
    for (const f of tempFiles) {
      fs.rmSync(f, { force: true });
    }
  });

  it("returns [] with a notice field on GET /templates/flagship and blocks clone in APP_ENV=pilot when FLAGSHIP_SEED_PATH is unset", async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.APP_ENV = "pilot";
    config.DEFAULT_AI_PROVIDER = "mock";
    delete (config as any).FLAGSHIP_SEED_PATH;

    const app = await buildApp(config, { skipAdvisoryLock: true });
    await app.ready();

    try {
      const { organization, token } = await createPilotAuthedOrg(
        app,
        "Pilot Flagship Restriction Org"
      );

      const listRes = await app.inject({
        method: "GET",
        url: "/api/v1/templates/flagship",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(listRes.statusCode).toBe(200);
      const body = listRes.json();
      expect(body.templates).toEqual([]);
      expect(body.total).toBe(0);
      expect(typeof body.notice).toBe("string");
      expect(body.notice.length).toBeGreaterThan(10);

      // Bundled challenges must NOT be cloneable in pilot without FLAGSHIP_SEED_PATH
      const cloneRes = await app.inject({
        method: "POST",
        url: `/api/v1/templates/flagship/${FLAGSHIP_CHALLENGES[0]!.slug}/clone`,
        headers: { authorization: `Bearer ${token}` },
        payload: { organizationId: organization.id },
      });
      expect(cloneRes.statusCode).toBe(404);

      // Practice Studio continues to serve bundled practice challenges safely
      const practiceRes = await app.inject({
        method: "GET",
        url: "/api/v1/practice/challenges",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(practiceRes.statusCode).toBe(200);
      expect(practiceRes.json().challenges.length).toBeGreaterThanOrEqual(5);
    } finally {
      await app.close();
    }
  });

  it("loads hiring flagship challenges from external FLAGSHIP_SEED_PATH in APP_ENV=pilot", async () => {
    const privateChallenge = {
      ...FLAGSHIP_CHALLENGES[0]!,
      id: "flagship_private_ext_1",
      slug: "private-ext-order-engine",
      title: "Private Order Settlement Engine",
      description: "External rotated challenge loaded from secret volume.",
    };

    const seedPath = path.join(os.tmpdir(), `flagship-seed-${Date.now()}.json`);
    fs.writeFileSync(seedPath, JSON.stringify([privateChallenge]), "utf8");
    tempFiles.push(seedPath);

    const config = loadConfig();
    config.NODE_ENV = "test";
    config.APP_ENV = "pilot";
    config.DEFAULT_AI_PROVIDER = "mock";
    (config as any).FLAGSHIP_SEED_PATH = seedPath;

    const app = await buildApp(config, { skipAdvisoryLock: true });
    await app.ready();

    try {
      const { organization, token } = await createPilotAuthedOrg(
        app,
        "External Seed Pilot Org"
      );

      const listRes = await app.inject({
        method: "GET",
        url: "/api/v1/templates/flagship",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(listRes.statusCode).toBe(200);
      const body = listRes.json();
      expect(body.total).toBe(1);
      expect(body.templates[0].slug).toBe("private-ext-order-engine");

      // External slug clones cleanly
      const extClone = await app.inject({
        method: "POST",
        url: "/api/v1/templates/flagship/private-ext-order-engine/clone",
        headers: { authorization: `Bearer ${token}` },
        payload: { organizationId: organization.id },
      });
      expect(extClone.statusCode).toBe(201);
      expect(extClone.json().slug).toBe("private-ext-order-engine");

      // Bundled slug is NOT cloneable when external seed replaces it
      const bundledClone = await app.inject({
        method: "POST",
        url: `/api/v1/templates/flagship/${FLAGSHIP_CHALLENGES[0]!.slug}/clone`,
        headers: { authorization: `Bearer ${token}` },
        payload: { organizationId: organization.id },
      });
      expect(bundledClone.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
