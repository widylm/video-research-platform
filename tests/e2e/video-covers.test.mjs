import assert from "node:assert/strict";
import {test} from "node:test";
import {coverByteLimit,instagramCoverUrl,isJpeg,fetchInstagramCover} from "../../lib/video-covers.ts";

test("covers accept only bounded JPEGs and verified Instagram CDN hosts", async()=>{
  assert.ok(instagramCoverUrl("https://scontent.cdninstagram.com/image.jpg?signature=test"));
  for(const url of ["http://scontent.cdninstagram.com/a", "https://cdninstagram.com.attacker.test/a", "https://127.0.0.1/a", "https://user:pass@scontent.fbcdn.net/a", "https://scontent.fbcdn.net:8443/a"]){
    assert.equal(instagramCoverUrl(url),null);
    assert.equal(await fetchInstagramCover(url),null);
  }
  assert.equal(isJpeg(new Uint8Array([255,216,255,1])),true);
  assert.equal(isJpeg(new Uint8Array([137,80,78,71])),false);
  const tooBig=new Uint8Array(coverByteLimit+1); tooBig.set([255,216,255]);
  assert.equal(isJpeg(tooBig),false);
});

test("cover downloads reject oversized streams, wrong types and redirects", async(t)=>{
  const url="https://scontent.cdninstagram.com/cover.jpg";
  const jpeg=new Uint8Array([255,216,255,1]);
  const fetch=t.mock.method(globalThis,"fetch",async()=>new Response(jpeg,{headers:{"Content-Type":"image/jpeg"}}));
  assert.deepEqual(await fetchInstagramCover(url),jpeg);
  assert.equal(fetch.mock.calls[0].arguments[1].redirect,"error");
  fetch.mock.mockImplementation(async()=>new Response(jpeg,{headers:{"Content-Type":"text/html"}}));
  assert.equal(await fetchInstagramCover(url),null);
  fetch.mock.mockImplementation(async()=>new Response(new Uint8Array(coverByteLimit+1),{headers:{"Content-Type":"image/jpeg"}}));
  assert.equal(await fetchInstagramCover(url),null);
  fetch.mock.mockImplementation(async()=>{throw new TypeError("redirect blocked");});
  assert.equal(await fetchInstagramCover(url),null);
});
