import test from 'node:test';
import assert from 'node:assert/strict';
import { autosave } from '../src/assets/private-draft.js';

test('加密写入进行中继续改笔，合并到最新稿，等待最后一次事务完成才显示成功',async()=>{
  const first = Promise.withResolvers(), last = Promise.withResolvers();
  const saved = [], messages = [];
  let text = '第一笔';
  const saver = autosave({
    save(data) {
      saved.push(data);
      return saved.length===1 ? first.promise : last.promise;
    }
  },()=>text,(...args)=>messages.push(args));
  saver.change();
  const pending = saver.flush();
  await Promise.resolve();
  assert.deepEqual(saved,['第一笔']);
  text = '第二笔';
  saver.change();
  text = '最新稿';
  saver.change();
  assert.equal(saver.flush(),pending);
  first.resolve({forked:true});
  await Promise.resolve();
  assert.deepEqual(saved,['第一笔','最新稿']);
  assert.equal(saver.pending(),true);
  assert.equal(messages.at(-1)[0],'saving');
  last.resolve({forked:false});
  assert.equal(await pending,true);
  assert.deepEqual(messages.at(-1),['saved',true]);
  assert.equal(saver.pending(),false);
  assert.equal(await saver.flush(),true);
  assert.equal(saved.length,2);
});

test('存储暂时不可用时保留待保存标记，重试使用最新内容',async()=>{
  let busy = true, text = '旧稿';
  const saved = [], messages = [];
  const saver = autosave({
    async save(data) {
      if (busy) throw Error();
      saved.push(data);
      return {forked:false};
    }
  },()=>text,state=>messages.push(state));
  saver.change();
  assert.equal(await saver.flush(),false);
  assert.equal(saver.pending(),true);
  assert.equal(messages.at(-1),'error');
  text = '新稿';
  busy = false;
  assert.equal(await saver.flush(),true);
  assert.deepEqual(saved,['新稿']);
  assert.equal(saver.pending(),false);
  assert.equal(messages.at(-1),'saved');
});

test('连续编辑期间仍会定期保存，停笔后等待防抖',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const saved=[];
  let index=0;
  const saver=autosave({async save(n){saved.push(n);return {forked:false};}},()=>index,()=>{});
  for (index=0;index<25;index++) {
    saver.change();
    t.mock.timers.tick(100);
    await Promise.resolve();
  }
  await Promise.resolve();
  assert.deepEqual(saved,[24]);
  saver.change();
  t.mock.timers.tick(349);
  await Promise.resolve();
  assert.deepEqual(saved,[24]);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.deepEqual(saved,[24,25]);
});
