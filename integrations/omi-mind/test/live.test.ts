/**
 * Live end-to-end test against a deployed omi-mind and a real MIND account.
 *   OMI_MIND_URL=https://omi-mind.vercel.app MIND_E2E_API_KEY=mind_... npx vitest run test/live.test.ts
 * Simulates Omi: setup with a fresh uid, check setup status, post a
 * conversation to the webhook, then confirm the entry is searchable in MIND.
 */
import { describe, expect, it } from "vitest";

const appUrl = process.env.OMI_MIND_URL?.replace(/\/+$/, "");
const key = process.env.MIND_E2E_API_KEY;
const mindBase = process.env.MIND_E2E_BASE_URL ?? "https://m-i-n-d.ai";

describe.skipIf(!appUrl || !key)("live: Omi → omi-mind → MIND", () => {
  it("connects a uid, receives a conversation and the memory is recalled from MIND", async () => {
    const uid = `e2e-uid-${Date.now()}`;
    const codeword = `omi-e2e-${Date.now()}`;

    const setup = await fetch(`${appUrl}/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ uid, mind_api_key: key }),
    });
    expect(setup.status).toBe(200);
    expect((await setup.json()).ok).toBe(true);

    const status = await (await fetch(`${appUrl}/setup/status?uid=${uid}`)).json();
    expect(status).toEqual({ is_setup_completed: true });

    const hook = await fetch(`${appUrl}/webhook/memory?uid=${uid}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: `memory_${codeword}`,
        created_at: new Date().toISOString(),
        started_at: new Date(Date.now() - 60_000).toISOString(),
        finished_at: new Date().toISOString(),
        transcript_segments: [
          { text: `The Omi end-to-end codeword is ${codeword}.`, speaker: "SPEAKER_00", speakerId: 0, is_user: true, start: 0, end: 4 },
        ],
        structured: { title: `Omi e2e ${codeword}`, overview: `Test conversation carrying ${codeword}.`, category: "other", action_items: [], events: [] },
        discarded: false,
      }),
    });
    const hookBody = await hook.json();
    expect(hookBody.status, JSON.stringify(hookBody)).toBe("saved");

    let found = false;
    for (let i = 0; i < 10 && !found; i++) {
      const r = await fetch(`${mindBase}/developer/v1/entries/search?query=${encodeURIComponent(codeword)}&limit=3`, {
        headers: { "X-API-Key": key! },
      });
      const data = await r.json();
      found = (data.entries ?? []).some((e: any) => e.entry_id === hookBody.entry_id);
      if (!found) await new Promise((res) => setTimeout(res, 2000));
    }
    expect(found).toBe(true);

    const disc = await fetch(`${appUrl}/disconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, mind_api_key: key }),
    });
    expect((await disc.json()).disconnected).toBe(true);
  }, 90_000);
});
