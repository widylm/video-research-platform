import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { startSupabaseStack } from "./supabase-stack.mjs";

test("creator library, resumable jobs, ingestion and top-200 respect team roles", { timeout: 240_000 }, async () => {
  const stack = await startSupabaseStack();
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try {
    const register = (role) => stack.restAs(role, "rpc/register_instagram_creators", { method: "POST",
      body: JSON.stringify({ p_usernames: ["creator.one", "creator.one", "creator.two"], p_source_hashtag: "aidrama" }) });
    assert.equal((await register("member")).status, 204);
    assert.equal((await register("viewer")).ok, false);
    assert.equal((await register("anon")).ok, false);
    const creators = await (await stack.restAs("member", "instagram_creators?select=*")).json();
    assert.equal(creators.length, 2);
    assert.ok(creators.every((creator) => creator.last_collected_at === null));
    const firstSeen = creators[0].first_seen_at;
    assert.equal((await (await stack.restAs("viewer", "instagram_creators?select=*")).json()).length,2);
    const grouped = await stack.restAs("member", "rpc/register_instagram_creators", {method:"POST",body:JSON.stringify({
      p_usernames:["creator.one"],p_source_hashtag:"aishortfilm"
    })});
    assert.equal(grouped.status,204);
    const multi = await (await stack.restAs("member", "instagram_creators?username=eq.creator.one")).json();
    assert.deepEqual(multi[0].discovered_hashtags,["aidrama","aishortfilm"]);
    await register("member");
    const again = await (await stack.restAs("member", `instagram_creators?username=eq.${creators[0].username}`)).json();
    assert.equal(again[0].first_seen_at, firstSeen);
    const job = await stack.restAs("member", "instagram_collection_jobs", { method: "POST",
      headers: { Prefer: "return=representation" }, body: JSON.stringify({ request: {stage: "profiles", author: "creator.one"} }) });
    assert.equal(job.status, 201);
    assert.equal((await (await stack.restAs("admin", "instagram_collection_jobs")).json()).length, 0);
    assert.equal((await (await stack.restAs("viewer", "instagram_collection_jobs")).json()).length, 0);
    assert.equal((await (await stack.restAs("member", "instagram_collection_jobs")).json()).length, 1);
    stack.sql(`
      begin;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${stack.users.member.id}"}', true);
      select public.upsert_collected_instagram_video(
        'TestReel' || n, 'https://www.instagram.com/reel/TestReel' || n || '/',
        'creator.one', 'Collected reel', '#aidrama', array['aidrama'], '2026-11-30', n, 0, 'aidrama'
      ) from generate_series(0,204) n;
      commit;
    `);
    const response = await stack.restAs("member", "rpc/search_saved_videos", { method: "POST", body: JSON.stringify({
      p_platform: "instagram", p_keywords: [], p_hashtags: ["aidrama"], p_from: null, p_to: null,
      p_min_views: null, p_min_likes: null, p_sort: "views", p_limit: 200,
    }) });
    assert.equal(response.status, 200);
    const videos = await response.json();
    assert.equal(videos.length, 200);
    assert.equal(videos[0].views, 204);
    assert.equal(videos.at(-1).views, 5);
    const all = await (await stack.restAs("member", "videos?is_mock=eq.false&author=eq.creator.one&select=id")).json();
    assert.equal(all.length, 205, "ranking must not discard collected videos");
    const page = await browser.newPage();
    await page.goto(stack.appUrl);
    await page.getByLabel("Электронная почта").fill(stack.users.member.email);
    await page.getByLabel("Пароль").fill(stack.users.member.password);
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.getByRole("button", { name: "Авторы", exact: true }).click();
    await page.getByRole("heading", {name: "Библиотека авторов · 2"}).waitFor();
    await page.getByRole("button", {name: "@creator.one",exact: true}).waitFor();
    await page.getByLabel("Авторы по хэштегу").selectOption("aishortfilm");
    await page.getByRole("heading", {name: "Библиотека авторов · 1"}).waitFor();
    assert.equal(await page.getByRole("button",{name:"@creator.two",exact:true}).count(),0);
    await page.getByLabel("Авторы по хэштегу").selectOption("aidrama");
    await page.getByRole("heading", {name: "Библиотека авторов · 2"}).waitFor();
    await page.reload();
    await page.getByRole("button", {name: "Авторы",exact: true}).click();
    await page.getByRole("heading", {name: "Библиотека авторов · 2"}).waitFor();
  } finally { await browser.close(); await stack.stop(); }
});
