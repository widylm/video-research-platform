import assert from "node:assert/strict";
import {test} from "node:test";
import {chromium} from "playwright";
import {fileURLToPath} from "node:url";
import {startSupabaseStack} from "./supabase-stack.mjs";

test("catalog mounts a playing video, preserves comments and highlights all three metrics", {timeout:180000}, async()=>{
  const stack=await startSupabaseStack();
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  try{
    stack.sql(`begin;set local role authenticated;
      select set_config('request.jwt.claims','{"sub":"${stack.users.member.id}"}',true);
      select public.upsert_collected_instagram_video_with_metrics('TestReelPlay1','https://www.instagram.com/reel/TestReelPlay1/',
        'play.creator','Playable Instagram','Demo reel',array['aidrama'],'2026-11-30',200000,50000,'aidrama',5000);
      commit;`);
    const forbidden=await stack.restAs('viewer','rpc/upsert_collected_instagram_video_with_metrics',{method:'POST',body:JSON.stringify({
      p_external_id:'DeniedReel',p_url:'https://www.instagram.com/reel/DeniedReel/',p_author:'play.creator',p_title:'Denied',p_description:'',p_hashtags:[],
      p_published_at:null,p_views:null,p_likes:null,p_source_hashtag:'aidrama',p_comments:1
    })});
    assert.equal(forbidden.ok,false);
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const media=fileURLToPath(new URL('./fixtures/player-smoke.mp4',import.meta.url));
    await page.route('**/embed/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:
      '<!doctype html><meta charset="utf-8"><button onclick="document.querySelector(\'video\').play()">Воспроизвести тестовый ролик</button><video controls playsinline preload="metadata" src="https://www.instagram.com/player-smoke.mp4" style="width:160px;height:288px"></video>'}));
    await page.route('**/player-smoke.mp4',route=>route.fulfill({path:media,contentType:'video/mp4'}));
    await page.goto(stack.appUrl);
    await page.getByLabel('Электронная почта').fill(stack.users.member.email);
    await page.getByLabel('Пароль').fill(stack.users.member.password);
    await page.getByRole('button',{name:'Войти',exact:true}).click();
    const card=page.locator('article').filter({has:page.getByRole('button',{name:'Playable Instagram',exact:true})});
    await card.scrollIntoViewIfNeeded();
    await card.locator('iframe[title="Видео Instagram"]').waitFor();
    const player=page.frameLocator('iframe[title="Видео Instagram"]');
    await player.getByRole('button',{name:'Воспроизвести тестовый ролик'}).click({timeout:10000}).catch(async(error)=>{
      throw new Error(error.message+'\n'+JSON.stringify(await Promise.all(page.frames().map(async(frame)=>({url:frame.url(),body:await frame.locator('body').innerText({timeout:1000}).catch(()=>"unavailable")})))));
    });
    await page.waitForTimeout(350);
    assert.equal(await player.locator('video').evaluate(video=>!video.paused && video.currentTime>0),true);
    const fmt=new Intl.NumberFormat('ru-RU');
    const views=card.getByLabel(`Просмотры: ${fmt.format(200000)}`,{exact:true});
    assert.match(await views.getAttribute('class'),/metric-high/);
    await card.getByLabel(`Лайки: ${fmt.format(50000)}`,{exact:true}).waitFor();
    await card.getByLabel(`Комментарии: ${fmt.format(5000)}`,{exact:true}).waitFor();
    await page.getByText('Цветовые пороги метрик',{exact:true}).click();
    await page.getByLabel('Подсветка: просмотры',{exact:true}).fill('3000000');
    assert.match(await views.getAttribute('class'),/metric-low/);
    await page.getByRole('button',{name:'Таблица',exact:true}).click();
    await page.getByRole('columnheader',{name:'Комментарии',exact:true}).waitFor();
    assert.equal(await page.locator('iframe[title="Видео Instagram"]').count(),0);
    await page.reload();
    await page.getByText('Цветовые пороги метрик',{exact:true}).click();
    assert.equal(await page.getByLabel('Подсветка: просмотры',{exact:true}).inputValue(),'3000000');
    const row=await (await stack.restAs('member','videos?external_id=eq.TestReelPlay1&select=comments')).json();
    assert.equal(row[0].comments,5000);
  }finally{await browser.close();await stack.stop();}
});
