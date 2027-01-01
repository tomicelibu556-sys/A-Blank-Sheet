import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceHeader, referenceSize, referenceBox } from '../src/assets/reference.js';

function png(w,h) {
  const bytes = new Uint8Array(24);
  bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16,w);
  view.setUint32(20,h);
  return bytes.buffer;
}

test('在解码前拒绝非位图、截断的文件头、零像素和超出内存限制的尺寸',()=>{
  for (const bad of [new TextEncoder().encode('<svg/>').buffer,new ArrayBuffer(0),
    png(1,1).slice(0,23),png(0,10),Uint8Array.of(255,216,255,225,0,0,255,255).buffer])
    assert.throws(()=>referenceHeader(bad),/PNG/);
  for (const [width,height] of [[8193,1],[8000,3001],[1,0xffffffff]]) {
    assert.throws(()=>referenceHeader(png(width,height)),/缩小/);
    assert.throws(()=>referenceSize({width,height}),/缩小/);
  }
  assert.deepEqual(referenceHeader(png(6000,4000)),{type:'image/png',width:6000,height:4000});
});

test('JPEG 跳过元数据里的缩略图，WebP 识别有损、无损和扩展文件头',()=>{
  const jpeg = Uint8Array.of(255,216,255,225,0,6,255,192,0,9,255,255,194,0,11,8,2,88,3,32,1,1,1,0);
  assert.deepEqual(referenceHeader(jpeg.buffer),{type:'image/jpeg',width:800,height:600});
  const webp = new Uint8Array(30);
  const view = new DataView(webp.buffer);
  webp.set(new TextEncoder().encode('RIFF....WEBPVP8 '));
  webp.set([0x9d,1,0x2a,32,3,88,2],23);
  const expected = {type:'image/webp',width:800,height:600};
  assert.deepEqual(referenceHeader(webp.buffer),expected);
  webp[15] = 76;
  webp[20] = 0x2f;
  view.setUint32(21,799+(599<<14),true);
  assert.deepEqual(referenceHeader(webp.buffer),expected);
  webp[15] = 88;
  webp.set([31,3,0,87,2,0],24);
  assert.deepEqual(referenceHeader(webp.buffer),expected);
});

test('显示副本限制长边和总像素，小图保留原始分辨率',()=>{
  for (const [width,height] of [[1,8192],[6500,1400],[6000,4000],[4200,5200],[300,150]]) {
    const copy = referenceSize({width,height});
    assert.ok(copy.width>0 && copy.height>0);
    assert.ok(Math.max(copy.width,copy.height)<=4096 && copy.width*copy.height<=8_000_000);
    assert.ok(copy.width<=width && copy.height<=height);
  }
  assert.deepEqual(referenceSize({width:300,height:150}),{width:300,height:150});
});

test('横竖参考图初始等比居中，放大保留中心，移出纸面时仍可拖回',()=>{
  const paper = {width:1000,height:700}, portrait = {width:300,height:600};
  assert.deepEqual(referenceBox(paper,portrait,1),{x:500,y:350,width:350,height:700});
  const photo = {width:600,height:300};
  assert.deepEqual(referenceBox(paper,photo,1),{x:500,y:350,width:1000,height:500});
  const moved = referenceBox(paper,photo,.5,{x:320,y:580});
  assert.deepEqual(referenceBox(paper,photo,2,moved),{x:320,y:580,width:2000,height:1000});
  const outside = referenceBox(paper,portrait,4,{x:9000,y:-9000});
  assert.equal(outside.x-outside.width/2,984);
  assert.equal(outside.y+outside.height/2,16);
  assert.deepEqual(referenceBox(paper,portrait,1),{x:500,y:350,width:350,height:700});
});
