import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { AVALON_COUNTS, AVALON_PRESETS, AVALON_TASKS, ROLES, WOLF_BOARDS, WOLF_KEYS } from './game-data.mjs';
import { advance, avalonThreshold, boardInfo, freshRoom, initialIntel, play, startGame, updateConfig, viewGame, wolfWinner } from './rules.mjs';
import { createApp } from './server.mjs';

const START=1_700_000_000_000;
const seats=n=>Array.from({length:n},(_,i)=>({id:'p'+(i+1),name:'玩家'+(i+1),ready:true}));
const legendary=['merlin','percival','loyal','loyal','loyal','loyal','assassin','morgana','mordred','oberon'];

function rig(type,roles,preset='base') {
  const room=freshRoom(type,1);
  room.seats=seats(roles.length);
  room.owner='p1';
  if(type==='wolf') room.config.board=WOLF_KEYS.map(role=>roles.filter(r=>r===role).length);
  else room.config.preset=preset;
  if(type==='wolf')Object.assign(room.config,{sheriffEnabled:false,lastWords:false});
  else room.config.ladyEnabled=false;
  startGame(room,START);
  room.game.players.forEach((p,i)=>{p.role=roles[i];});
  if(type==='wolf') room.game.wolf.potions=Object.fromEntries(room.game.players.filter(p=>p.role==='witch').map(p=>[p.id,{save:true,poison:true}]));
  else room.game.avalon.leader=0;
  advance(room,START+30_000);
  return room;
}
function act(room,id,action,data={}) {
  const at=room.game.phaseAt+10;
  play(room,id,action,data,at);
  advance(room,at);
}
function night(room,id,target,choice='target') {
  act(room,id,'nightSubmit',{target,choice});
  act(room,id,'nightReady');
}

test('狼人杀七张人数表与阿瓦隆六张人数表逐项发牌',()=>{
  for(const [n,counts] of Object.entries(WOLF_BOARDS)){
    const room=freshRoom('wolf',1);
    room.seats=seats(Number(n));
    startGame(room,START);
    assert.deepEqual(WOLF_KEYS.map(role=>room.game.players.filter(p=>p.role===role).length),counts);
  }
  for(const [n,[good,bad]] of Object.entries(AVALON_COUNTS)){
    for(const preset of Object.keys(AVALON_PRESETS)){
      const room=freshRoom('avalon',1);
      room.seats=seats(Number(n));
      room.config.preset=preset;
      if(boardInfo(room).error){assert.throws(()=>startGame(room,START));continue;}
      startGame(room,START);
      const roles=room.game.players.map(p=>p.role);
      assert.equal(roles.filter(r=>ROLES[r].side==='好人').length,good);
      assert.equal(roles.filter(r=>ROLES[r].side==='邪恶').length,bad);
      assert.equal(roles.filter(r=>r==='merlin').length,1);
      assert.equal(roles.filter(r=>r==='assassin').length,1);
    }
  }
});
test('人数错误阻止开局，屠边缺类阻止保存，重复神职及五分钟夜晚有效',()=>{
  const room=freshRoom('wolf',1);
  room.seats=seats(7);
  room.owner='p1';
  updateConfig(room,{board:[2,3,2,1,1,0],winMode:'city',nightSeconds:180});
  assert.throws(()=>startGame(room,START),/身份牌总数/);
  assert.equal(room.seats.filter(p=>p.ready).length,1);
  assert.throws(()=>updateConfig(room,{board:[2,5,0,0,0,0],winMode:'edge',nightSeconds:180}),/屠边/);
  updateConfig(room,{board:[2,1,2,1,1,0],winMode:'edge',nightSeconds:300});
  startGame(room,START);
  assert.equal(room.game.players.filter(p=>p.role==='seer').length,2);
  advance(room,START+30_000);
  assert.equal(room.game.deadline-room.game.phaseAt,150_000);
  assert.equal(room.game.wolf.night.end-room.game.phaseAt,300_000);
});

test('同守同救、独立药剂、猎人天亮翻牌资格与猎人互带可开枪',()=>{
  const room=rig('wolf',['wolf','wolf','guard','guard','witch','witch','hunter','hunter','hunter','villager']);
  const g=room.game;
  night(room,'p1','p7');night(room,'p2','p7');night(room,'p3','p7');night(room,'p4','p8');
  assert.equal(g.phase,'night_two');
  night(room,'p5',null,'save');night(room,'p6','p8','poison');
  assert.equal(g.phase,'day_hunter');
  assert.equal(viewGame(room,'p7',[]).me.canAct,true);
  assert.equal(viewGame(room,'p8',[]).me.canAct,false);
  assert.equal(viewGame(room,'p9',[]).me.canAct,false);
  act(room,'p7','dayShot',{target:'p9'});
  assert.equal(g.phase,'day_hunter');
  assert.equal(viewGame(room,'p9',[]).me.canAct,true);
  act(room,'p9','dayShot',{target:null});
  assert.deepEqual(g.deaths.map(d=>[d.id,d.cause]),[['p7','bite'],['p8','poison'],['p9','shot']]);
  assert.equal(g.wolf.potions.p5.save,false);
  assert.equal(g.wolf.potions.p6.poison,false);
});

test('毒药与狼刀同中猎人时无枪，查验仅本人可见，暂选超时作废',()=>{
  const room=rig('wolf',['wolf','wolf','witch','hunter','seer','villager']);
  night(room,'p1','p4');night(room,'p2','p4');night(room,'p5','p1');
  assert.equal(viewGame(room,'p5',[]).me.checks[0].camp,'狼人');
  assert.deepEqual(viewGame(room,'p6',[]).me.checks,[]);
  night(room,'p3','p4','poison');
  assert.equal(room.game.phase,'dawn');
  assert.deepEqual(room.game.deaths.map(d=>d.cause),['poison']);
  const timeout=rig('wolf',['wolf','wolf','witch','guard','seer','villager']);
  act(timeout,'p1','wolfDraft',{target:'p6'});
  advance(timeout,timeout.game.wolf.night.end);
  assert.equal(timeout.game.phase,'discussion');
  assert.equal(timeout.game.deaths.length,0);
  assert.throws(()=>act(timeout,'p1','nightSubmit',{choice:'target',target:'p6'}),/夜间阶段/);
});

test('首夜自救、后续自救受限、守卫连续限制、多毒只出局一次',()=>{
  const room=rig('wolf',['wolf','wolf','guard','witch','witch','villager']);
  const g=room.game;
  night(room,'p1','p4');night(room,'p2','p4');night(room,'p3','p6');
  assert.equal(viewGame(room,'p4',[]).me.canSave,true);
  night(room,'p4',null,'save');night(room,'p5',null,'pass');
  advance(room,g.deadline);
  act(room,'p1','openDayVote');act(room,'p1','forcePhase',{confirm:true});
  advance(room,g.deadline);
  assert.throws(()=>act(room,'p3','nightSubmit',{target:'p6',choice:'target'}),/连续/);
  night(room,'p1','p5');night(room,'p2','p5');night(room,'p3',null,'pass');
  assert.equal(viewGame(room,'p5',[]).me.canSave,false);
  night(room,'p4','p6','poison');night(room,'p5','p6','poison');
  assert.equal(g.deaths.filter(d=>d.id==='p6').length,1);
});

test('最高票并列进入 PK，候选禁投，白天猎人结算后再判断胜负',()=>{
  const room=rig('wolf',['wolf','wolf','hunter','seer','villager','villager']);
  const g=room.game;
  advance(room,g.wolf.night.end+5000);
  act(room,'p1','openDayVote');
  g.players.forEach((p,i)=>act(room,p.id,'dayVote',{target:i%2?'p4':'p3'}));
  assert.equal(g.phase,'pk_discussion');
  act(room,'p1','openDayVote');
  assert.throws(()=>act(room,'p3','dayVote',{target:'p4'}),/权限/);
  act(room,'p1','dayVote',{target:'p3'});
  act(room,'p1','forcePhase',{confirm:true});
  assert.equal(g.phase,'day_hunter');
  act(room,'p3','dayShot',{target:'p2'});
  assert.deepEqual(g.deaths.map(d=>d.cause),['exile','shot']);
  assert.equal(g.phase,'day_result');
  const tie=rig('wolf',['wolf','wolf','hunter','seer','villager','villager']);
  advance(tie,tie.game.wolf.night.end+5000);
  act(tie,'p1','openDayVote');
  tie.game.players.forEach(p=>act(tie,p.id,'dayVote',{target:p.id}));
  assert.match(tie.game.events.find(e=>e.kind==='no_exile').reason,/无可投票/);
});

test('屠城、屠边与双方全灭平局',()=>{
  const g=rig('wolf',['wolf','wolf','hunter','seer','villager','villager']).game;
  for(const p of g.players)p.alive=p.role!=='villager';
  assert.equal(wolfWinner(g),null);
  g.settings.winMode='edge';
  assert.equal(wolfWinner(g)[0],'wolf');
  for(const p of g.players)p.alive=false;
  assert.equal(wolfWinner(g)[0],'draw');
});

test('梅林、派西维尔、莫德雷德、奥伯伦的初始情报',()=>{
  const {game:g}=rig('avalon',legendary,'full');
  const intel=i=>initialIntel(g,g.players[i])?.players;
  assert.deepEqual(intel(0),['p7','p8','p10']);
  assert.deepEqual(intel(1),['p1','p8']);
  assert.equal(intel(2),undefined);
  assert.deepEqual(intel(6),['p8','p9']);
  assert.equal(intel(9),undefined);
});

function quest(room,fail) {
  const g=room.game;
  const av=g.avalon;
  const evil=g.players.filter(p=>ROLES[p.role].side==='邪恶').slice(0,fail);
  const team=[...evil,...g.players.filter(p=>!evil.includes(p))].slice(0,AVALON_TASKS[g.players.length][av.round]);
  act(room,g.players[av.leader].id,'nominate',{team:team.map(p=>p.id)});
  for(const p of g.players)act(room,p.id,'teamVote',{choice:'yes'});
  for(const [i,p] of team.entries())act(room,p.id,'missionCard',{choice:i<fail?'fail':'success'});
  return av.results.at(-1);
}

test('第四轮需要两张失败牌，三胜进入刺杀，三败直接结束',()=>{
  const room=rig('avalon',legendary,'full');
  for(const fail of [1,0,0]){quest(room,fail);advance(room,room.game.deadline);}
  assert.equal(avalonThreshold(room.game),2);
  assert.equal(quest(room,1).passed,true);
  advance(room,room.game.deadline);
  assert.equal(room.game.phase,'assassination');
  assert.equal(room.game.outcome,null);
  assert.throws(()=>act(room,'p1','assassinate',{target:'p2',confirm:true}),/只有刺客/);
  act(room,'p7','assassinate',{target:'p1',confirm:true});
  assert.equal(room.game.outcome.winner,'evil');
  const other=rig('avalon',legendary,'full');
  for(let i=0;i<3;i++){quest(other,1);advance(other,other.game.deadline);}
  assert.equal(other.game.outcome.reason,'三次任务失败');
});

test('平票否决、按座位轮换、同一任务五次否决',()=>{
  const room=rig('avalon',['merlin','loyal','loyal','loyal','assassin','minion']);
  const g=room.game;
  act(room,'p1','nominate',{team:['p1','p2']});
  g.players.forEach((p,i)=>act(room,p.id,'teamVote',{choice:i<3?'yes':'no'}));
  assert.equal(g.avalon.leader,1);
  assert.equal(g.avalon.rejects,1);
  for(let i=0;i<4;i++)act(room,'p1','forcePhase',{confirm:true});
  assert.equal(g.outcome.reason,'同一任务连续五次组队被否决');
});

async function listen(options){
  const app=createApp(options);
  await new Promise((done,fail)=>{app.server.once('error',fail);app.server.listen(0,'127.0.0.1',done);});
  return {app,origin:'http://127.0.0.1:'+app.server.address().port};
}

function client(shared){
  const cookies=new Map();
  async function request(path,body){
    const headers={};
    if(cookies.size)headers.cookie=[...cookies].map(([k,v])=>k+'='+v).join('; ');
    if(body!==undefined){headers.origin=shared.origin;headers['content-type']='application/json';}
    const res=await fetch(shared.origin+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
    for(const line of (typeof res.headers.getSetCookie==="function"?res.headers.getSetCookie():(res.headers.get("set-cookie")?.split(/,(?=\s*[a-zA-Z0-9_-]+=)/)??[]))){
      const [k,v]=line.trim().split(';')[0].split('=');
      if(v)cookies.set(k,v);else cookies.delete(k);
    }
    return res;
  }
  async function get(path){return (await request(path)).json();}
  async function post(path,body,status=200){
    const res=await request(path,body);
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  }
  const state=id=>get('/api/rooms/'+id);
  async function action(id,name,data={},status=200,initial){
    const {game}=initial??await state(id);
    return post('/api/rooms/'+id+'/actions',{action:name,data,gameId:game?.id,turn:game?.turn},status);
  }
  return {request,get,post,state,action};
}
async function sseNext(reader){
  const part=await reader.read();
  assert.equal(part.done,false);
  const row=new TextDecoder().decode(part.value).split('\n').find(line=>line.startsWith('data: '));
  return row?JSON.parse(row.slice(6)):sseNext(reader);
}

test('狼人杀独立会话并发入座和 SSE、私聊、恢复、转交、重启及中止归档',{timeout:12_000},async()=>{
  let now=START;
  const dataDir=mkdtempSync(join(process.cwd(),'.qa-wolf-'));
  const options={dataDir,now:()=>now,clockInterval:0,adminPassword:'test-credentials-2026'};
  const shared=await listen(options);
  try{
    const id='wolf-1';
    const players=Array.from({length:6},()=>client(shared));
    const outsider=client(shared);
    await Promise.all(players.map(async c=>{await (await c.request('/')).text();}));
    const joined=await Promise.all(players.map((p,i)=>p.action(id,'join',{name:'玩家'+i})));
    assert.equal(joined.filter(s=>s.self.owner).length,1);
    assert.equal((await outsider.state(id)).seats,undefined);
    await outsider.action(id,'join',{name:'玩家0'},409);
    await outsider.action('avalon-1','join',{name:'玩家0'});
    const owner=players[joined.findIndex(s=>s.self.owner)];
    const guest=players.find(c=>c!==owner);
    let cfg=await owner.state(id);
    await guest.action(id,'configure',{epoch:cfg.configEpoch},403);
    cfg=await owner.action(id,'configure',{board:null,winMode:'city',nightSeconds:180,sheriffEnabled:false,lastWords:false,epoch:cfg.configEpoch});
    for(const p of players.filter(p=>p!==owner))await p.action(id,'ready',{ready:true,epoch:cfg.configEpoch});
    await owner.action(id,'start',{confirm:true,epoch:cfg.configEpoch});
    for(const p of players)await p.action(id,'identityConfirm');
    const views=await Promise.all(players.map(p=>p.state(id)));
    assert.equal(new Set(views.map(s=>s.game.night.end)).size,1);
    assert.ok(views[0].game.players.every(p=>!p.role));
    const wolves=players.filter((_,i)=>views[i].game.me.role==='wolf');
    const good=players.find((_,i)=>views[i].game.me.role!=='wolf');
    const stream=await wolves[1].request('/api/rooms/'+id+'/stream');
    const reader=stream.body.getReader();
    try{
      assert.equal((await sseNext(reader)).game.phase,'night_one');
      await wolves[0].action(id,'wolfChat',{message:'only-in-transient-test-chat'});
      assert.equal((await sseNext(reader)).game.me.chat[0].message,'only-in-transient-test-chat');
      assert.equal((await good.state(id)).game.me.chat,undefined);
      await good.action(id,'wolfChat',{message:'不可见'},403);
    }finally{await reader.cancel();}
    const newDevice=client(shared);
    const old=await guest.state(id);
    await newDevice.action(id,'recover',{name:old.self.name,code:'00000000000000000000'},403);
    const pending=await newDevice.action(id,'recover',{name:old.self.name,code:joined[players.indexOf(guest)].code});
    assert.equal(pending.recovery.status,'pending');
    const req=(await owner.state(id)).requests[0];
    await owner.action(id,'recoveryDecision',{target:req.id,allow:true,expires:req.expires});
    assert.equal((await newDevice.state(id)).game.me.role,old.game.me.role);
    assert.equal((await guest.state(id)).self,undefined);
    now+=110_000;
    await newDevice.state(id);
    now+=11_000;
    shared.app.tick();
    assert.equal((await newDevice.state(id)).self.owner,true);
    assert.equal((await owner.state(id)).self.owner,false);
    await shared.app.close();
    Object.assign(shared,await listen(options));
    const resumed=await newDevice.state(id);
    assert.equal(resumed.game.night.end,views[0].game.night.end);
    assert.equal(resumed.game.phase,'night_two');
    now=resumed.game.night.end;
    shared.app.tick();
    assert.equal((await newDevice.state(id)).game.phase,'discussion');
    await newDevice.action(id,'reset',{confirm:true,epoch:resumed.configEpoch});
    const url='/api/matches/'+resumed.game.id;
    const report=await newDevice.get(url);
    assert.equal(report.outcome.winner,'aborted');
    assert.ok(report.events.some(e=>e.kind==='owner_change'));
    assert.ok(report.players.every(p=>!p.role));
    assert.equal((await outsider.request(url)).status,404);
    assert.ok(readdirSync(dataDir).every(f=>!readFileSync(join(dataDir,f)).includes('only-in-transient-test-chat')));
  }finally{await shared.app.close();rmSync(dataDir,{recursive:true,force:true});}
});

test('阿瓦隆完整联机、秘密牌隔离及密码授权导出',{timeout:12_000},async()=>{
  let now=START;
  const dataDir=mkdtempSync(join(process.cwd(),'.qa-avalon-'));
  const shared=await listen({dataDir,now:()=>now,clockInterval:0,adminPassword:'test-credentials-2026'});
  try{
    const id='avalon-2';
    const players=Array.from({length:5},()=>client(shared));
    for(const [i,p] of players.entries())await p.action(id,'join',{name:'玩家'+i});
    const owner=players[0];
    let cfg=await owner.state(id);
    cfg=await owner.action(id,'configure',{preset:'base',ladyEnabled:false,epoch:cfg.configEpoch});
    for(const p of players.slice(1))await p.action(id,'ready',{ready:true,epoch:cfg.configEpoch});
    for(const p of players)await p.action(id,'tutorialRedirect',{});
    now+=90_000;
    for(const p of players)await p.action(id,'tutorialConfirm',{});
    await owner.action(id,'start',{confirm:true,epoch:cfg.configEpoch});
    for(const p of players)await p.action(id,'identityConfirm');
    const states=await Promise.all(players.map(p=>p.state(id)));
    const byId=id=>players[states.findIndex(s=>s.self.id===id)];
    const gameId=states[0].game.id;
    for(let i=0;i<3;i++){
      const {game:g}=await owner.state(id);
      const team=g.players.slice(0,g.avalon.taskSize).map(p=>p.id);
      await byId(g.avalon.leader).action(id,'nominate',{team});
      await owner.action(id,'teamVote',{choice:'yes'});
      const unvoted=await players[1].state(id);
      assert.equal(unvoted.game.me.teamVote,null);
      assert.equal(unvoted.game.avalon.votes,undefined);
      for(const p of players.slice(1))await p.action(id,'teamVote',{choice:'yes'});
      const good=states.find(s=>team.includes(s.self.id)&&ROLES[s.game.me.role].side==='好人');
      if(good)await byId(good.self.id).action(id,'missionCard',{choice:'fail'},403);
      await byId(team[0]).action(id,'missionCard',{choice:'success'});
      assert.equal((await byId(team[1]).state(id)).game.avalon.cards,undefined);
      await owner.action(id,'forcePhase',{confirm:true});
      assert.equal((await owner.request('/api/matches/'+gameId)).status,404);
      now+=5001;
      shared.app.tick();
    }
    const assassin=states.find(s=>s.game.me.role==='assassin');
    assert.equal((await byId(assassin.self.id).state(id)).game.phase,'assassination');
    const wrong=states.find(s=>!['merlin','assassin'].includes(s.game.me.role));
    await byId(assassin.self.id).action(id,'assassinate',{confirm:true,target:wrong.self.id});
    const report=await owner.get('/api/matches/'+gameId);
    assert.equal(report.outcome.winner,'good');
    assert.equal(report.events.filter(e=>e.kind==='mission_cards').length,3);
    const admin=client(shared);
    assert.equal((await admin.request('/api/admin/overview')).status,401);
    await admin.post('/api/admin/login',{password:'bad'},401);
    await admin.post('/api/admin/login',{password:'test-credentials-2026'});
    assert.equal((await admin.get('/api/admin/overview')).rooms.length,6);
    const exported=await admin.request('/api/admin/matches/'+gameId+'/export');
    assert.equal(exported.status,200);
    assert.deepEqual(await exported.json(),report);
  }finally{await shared.app.close();rmSync(dataDir,{recursive:true,force:true});}
});

test('狼人杀完整联机胜负、复盘权限与保留座位再开局',{timeout:12_000},async()=>{
  let now=START;
  const dataDir=mkdtempSync(join(process.cwd(),'.qa-finish-'));
  const shared=await listen({dataDir,now:()=>now,clockInterval:0});
  try{
    const id='wolf-2';
    const players=Array.from({length:6},()=>client(shared));
    for(const [i,p] of players.entries())await p.action(id,'join',{name:'玩家'+i});
    const owner=players[0];
    const open=await owner.state(id);
    const configured=await owner.action(id,'configure',{board:[2,4,0,0,0,0],winMode:'city',nightSeconds:180,sheriffEnabled:false,lastWords:false,epoch:open.configEpoch});
    for(const p of players.slice(1))await p.action(id,'ready',{ready:true,epoch:configured.configEpoch});
    await owner.action(id,'start',{confirm:true,epoch:configured.configEpoch});
    for(const p of players)await p.action(id,'identityConfirm');
    const dealt=await Promise.all(players.map(p=>p.state(id)));
    const gameId=dealt[0].game.id;
    const wolves=dealt.filter(s=>s.game.me.role==='wolf').map(s=>s.self.id);
    for(const target of wolves){
      const {game:g}=await owner.state(id);
      now=g.night.end+5000;
      shared.app.tick();
      await owner.action(id,'openDayVote');
      const live=g.players.filter(p=>p.alive).map(p=>players[dealt.findIndex(s=>s.self.id===p.id)]);
      for(const p of live)await p.action(id,'dayVote',{target});
      const state=await owner.state(id);
      if(state.game.phase==='day_result'){now=state.game.deadline;shared.app.tick();}
    }
    const ended=await owner.state(id);
    assert.equal(ended.game.outcome.winner,'good');
    const report=await players[5].get('/api/matches/'+gameId);
    assert.equal(report.players.length,6);
    assert.deepEqual(report.deaths.map(d=>d.id),wolves);
    assert.ok((await players[5].get('/api/history')).rows.some(row=>row.id===gameId));
    const next=await owner.action(id,'next');
    assert.equal(next.game,undefined);
    assert.equal(next.seats.length,6);
    assert.equal(next.seats.filter(p=>p.ready).length,1);
  }finally{await shared.app.close();rmSync(dataDir,{recursive:true,force:true});}
});
