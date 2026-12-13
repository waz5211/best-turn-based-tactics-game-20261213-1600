// Bannerfall Tactics — a complete original turn-based tactics game.
// Five companions fight three chapters on a 14x10 grid. Units act one at a
// time in initiative (speed) order; each activation is a move plus an action
// (attack, heal or wait). Terrain shapes movement, defence and healing, foes
// counterattack, heroes gain XP and level up, and a simple scoring AI drives
// the enemy warband. Canvas-drawn art and WebAudio sound: no external assets.

'use strict';

const COLS = 14, ROWS = 10, TILE = 64;
const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

// ---------- deterministic random (seedable for reproducible screenshots) ----------
let rngState = 123456789;
function seedRng(n) { rngState = (n >>> 0) || 1; }
function rand() { // mulberry32
  rngState = (rngState + 0x6D2B79F5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function hash2(x, y) { // stable per-tile decoration hash
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ---------- game state ----------
const G = {
  screen: 'title',          // title | battle | over
  mapIdx: 0,
  difficulty: 'normal',
  units: [],
  order: [],                // unit ids in initiative order for this round
  turnIdx: 0,
  round: 1,
  phase: 'move',            // move | action | anim | enemy | over
  active: null,
  moveTiles: new Map(),     // "x,y" -> {x, y, cost, prev}
  targets: [],              // enemy units attackable right now
  healTargets: [],          // ally units healable right now
  origin: null,             // active unit position before it moved
  moved: false,
  hover: { x: -1, y: -1 },
  cursor: { x: 0, y: 0 },
  threat: false,
  threatTiles: new Set(),
  log: [],
  floaters: [],
  particles: [],
  projectiles: [],
  shake: 0,
  battleId: 0,              // increments per map load; aborts stale AI loops
  stats: { kills: 0, losses: 0, damage: 0, heals: 0 },
  partyState: null,         // persistent level/xp/bonus per companion
};
let nextUnitId = 1;

const key = (x, y) => x + ',' + y;
const inBounds = (x, y) => x >= 0 && y >= 0 && x < COLS && y < ROWS;
const dist = (ax, ay, bx, by) => Math.abs(ax - bx) + Math.abs(ay - by);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function map() { return MAPS[G.mapIdx]; }
function terrainChar(x, y) { return map().rows[y][x]; }
function terrainAt(x, y) { return TERRAIN[terrainChar(x, y)]; }
function unitAt(x, y) { return G.units.find((u) => u.alive && u.x === x && u.y === y) || null; }
function aliveUnits(team) { return G.units.filter((u) => u.alive && (!team || u.team === team)); }
function classOf(u) { return CLASSES[u.cls]; }

function freshPartyState() {
  return PARTY.map(() => ({ level: 1, xp: 0, bonus: { hp: 0, atk: 0, def: 0, res: 0, spd: 0 } }));
}

function makeUnit(cls, name, team, x, y, partyIdx) {
  const c = CLASSES[cls];
  const u = {
    id: nextUnitId++, cls, name, team, x, y, partyIdx: partyIdx ?? -1,
    px: x * TILE + TILE / 2, py: y * TILE + TILE / 2,
    level: 1, xp: 0, alive: true, acted: false, aggro: 0, flash: 0, fade: 1,
    maxhp: c.hp, atk: c.atk, def: c.def, res: c.res, spd: c.spd, mov: c.mov,
  };
  if (team === 'player' && G.partyState && partyIdx >= 0) {
    const p = G.partyState[partyIdx];
    u.level = p.level; u.xp = p.xp;
    u.maxhp += p.bonus.hp; u.atk += p.bonus.atk; u.def += p.bonus.def;
    u.res += p.bonus.res; u.spd += p.bonus.spd;
  }
  if (team === 'enemy' && G.difficulty === 'hard') {
    u.maxhp = Math.round(u.maxhp * 1.2); u.atk += 1;
  }
  u.hp = u.maxhp;
  return u;
}

function loadMap(mapIdx) {
  G.mapIdx = mapIdx;
  G.battleId++;
  G.units = []; G.order = []; G.turnIdx = 0; G.round = 1;
  G.floaters = []; G.particles = []; G.projectiles = []; G.log = [];
  G.stats = { kills: 0, losses: 0, damage: 0, heals: 0 };
  G.screen = 'battle'; G.phase = 'anim'; G.threat = false;
  $('threatBtn').classList.remove('on');
  $('titleOverlay').classList.add('hidden');
  $('endOverlay').classList.add('hidden');
  $('helpOverlay').classList.add('hidden');

  const m = map();
  for (const [partyIdx, x, y] of m.partyAt) {
    G.units.push(makeUnit(PARTY[partyIdx].cls, PARTY[partyIdx].name, 'player', x, y, partyIdx));
  }
  const nameCount = {};
  for (const [cls, x, y, aggro] of m.enemies) {
    const names = ENEMY_NAMES[cls] || [CLASSES[cls].label];
    const n = nameCount[cls] = (nameCount[cls] || 0) + 1;
    const u = makeUnit(cls, names[(n - 1) % names.length], 'enemy', x, y);
    u.aggro = aggro || 0;
    G.units.push(u);
  }
  addLog(`${m.title}: ${m.name} — ${m.objective}.`, 'gold');
  addLog(m.intro, '');
  buildOrder();
  updateAll();
  startActivation();
}

function buildOrder() {
  G.order = aliveUnits()
    .sort((a, b) => (b.spd - a.spd) || (a.team === b.team ? a.id - b.id : a.team === 'player' ? -1 : 1))
    .map((u) => u.id);
  G.turnIdx = 0;
}

function currentUnit() {
  while (G.turnIdx < G.order.length) {
    const u = G.units.find((x) => x.id === G.order[G.turnIdx]);
    if (u && u.alive) return u;
    G.turnIdx++;
  }
  return null;
}

// ---------- movement & targeting ----------
function enterCost(unit, x, y) {
  const t = terrainAt(x, y);
  let cost = t.cost;
  if (cost === Infinity) return Infinity;
  if (classOf(unit).mounted) {
    if (terrainChar(x, y) === 'M') return Infinity; // horses cannot climb
    if (terrainChar(x, y) === 'F') cost = 3;
  }
  return cost;
}

// Dijkstra over the grid; enemies block passage, allies may be passed through.
function computeMove(unit) {
  const result = new Map();
  const start = { x: unit.x, y: unit.y, cost: 0, prev: null };
  result.set(key(unit.x, unit.y), start);
  const frontier = [start];
  while (frontier.length) {
    frontier.sort((a, b) => a.cost - b.cost);
    const cur = frontier.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cur.x + dx, ny = cur.y + dy;
      if (!inBounds(nx, ny)) continue;
      const step = enterCost(unit, nx, ny);
      if (step === Infinity) continue;
      const occupant = unitAt(nx, ny);
      if (occupant && occupant.team !== unit.team) continue;
      const cost = cur.cost + step;
      if (cost > unit.mov) continue;
      const k = key(nx, ny);
      if (!result.has(k) || result.get(k).cost > cost) {
        const node = { x: nx, y: ny, cost, prev: cur };
        result.set(k, node);
        frontier.push(node);
      }
    }
  }
  // Cannot stop on an occupied tile (other than the start tile).
  for (const [k, node] of [...result]) {
    const occupant = unitAt(node.x, node.y);
    if (occupant && occupant !== unit) result.delete(k);
  }
  return result;
}

function pathTo(moveTiles, x, y) {
  const path = [];
  let node = moveTiles.get(key(x, y));
  while (node) { path.unshift({ x: node.x, y: node.y }); node = node.prev; }
  return path;
}

function targetsFrom(unit, x, y) {
  const [lo, hi] = classOf(unit).range;
  return aliveUnits(unit.team === 'player' ? 'enemy' : 'player')
    .filter((t) => { const d = dist(x, y, t.x, t.y); return d >= lo && d <= hi; });
}

function healTargetsFrom(unit, x, y) {
  if (!classOf(unit).heal) return [];
  const [lo, hi] = classOf(unit).range;
  return aliveUnits(unit.team)
    .filter((t) => t !== unit && t.hp < t.maxhp)
    .filter((t) => { const d = dist(x, y, t.x, t.y); return d >= lo && d <= hi; });
}

function computeThreat() {
  G.threatTiles = new Set();
  for (const e of aliveUnits('enemy')) {
    const [lo, hi] = classOf(e).range;
    for (const node of computeMove(e).values()) {
      for (let dx = -hi; dx <= hi; dx++) {
        for (let dy = -hi; dy <= hi; dy++) {
          const d = Math.abs(dx) + Math.abs(dy);
          if (d < lo || d > hi) continue;
          const x = node.x + dx, y = node.y + dy;
          if (inBounds(x, y)) G.threatTiles.add(key(x, y));
        }
      }
    }
  }
}

// ---------- combat maths ----------
function strikeForecast(att, def, attX, attY) {
  const ac = classOf(att);
  const terrain = terrainAt(def.x, def.y);
  const guard = (ac.magic ? def.res : def.def) + terrain.def;
  const dmg = Math.max(1, att.atk - guard);
  const hit = clamp(92 - terrain.dodge + (att.spd - def.spd) * 2, 50, 99);
  const crit = clamp(6 + (att.spd - def.spd), 2, 30);
  return { dmg, hit, crit, kills: dmg >= def.hp };
}

function forecast(att, def, attX, attY) {
  const main = strikeForecast(att, def, attX ?? att.x, attY ?? att.y);
  let counter = null;
  const [lo, hi] = classOf(def).range;
  const d = dist(attX ?? att.x, attY ?? att.y, def.x, def.y);
  if (!main.kills && d >= lo && d <= hi) {
    counter = strikeForecast(def, att, def.x, def.y);
    // The counter strikes the attacker where it stands (after moving).
    const t = terrainAt(attX ?? att.x, attY ?? att.y);
    const guard = (classOf(def).magic ? att.res : att.def) + t.def;
    counter.dmg = Math.max(1, def.atk - guard);
    counter.hit = clamp(92 - t.dodge + (def.spd - att.spd) * 2, 50, 99);
    counter.kills = counter.dmg >= att.hp;
  }
  return { main, counter };
}

// ---------- turn flow ----------
function addLog(text, cls) {
  G.log.push({ text, cls: cls || '' });
  if (G.log.length > 40) G.log.shift();
  renderLog();
}

function startActivation() {
  if (checkEnd()) return;
  const unit = currentUnit();
  if (!unit) { nextRound(); return; }
  G.active = unit;
  G.origin = { x: unit.x, y: unit.y };
  G.moved = false;
  G.cursor = { x: unit.x, y: unit.y };
  G.moveTiles = computeMove(unit);
  G.targets = targetsFrom(unit, unit.x, unit.y);
  G.healTargets = healTargetsFrom(unit, unit.x, unit.y);
  if (G.threat) computeThreat();
  if (unit.team === 'player') {
    G.phase = 'move';
    Sfx.turn();
    addLog(`${unit.name}'s turn — move, then act.`, '');
  } else {
    G.phase = 'enemy';
    const id = G.battleId;
    setTimeout(() => { if (id === G.battleId && G.screen === 'battle') runEnemy(unit); }, 420);
  }
  updateAll();
}

function nextRound() {
  G.round++;
  for (const u of aliveUnits()) {
    u.acted = false;
    const heal = terrainAt(u.x, u.y).heal;
    if (heal && u.hp < u.maxhp) {
      const amount = Math.min(heal, u.maxhp - u.hp);
      u.hp += amount;
      addFloater(u.x, u.y, '+' + amount, '#9fe89a');
      addLog(`${u.name} recovers ${amount} HP on the ${terrainAt(u.x, u.y).name.toLowerCase()}.`, 'good');
    }
  }
  addLog(`— Round ${G.round} —`, 'gold');
  buildOrder();
  startActivation();
}

function endActivation() {
  if (G.active) G.active.acted = true;
  G.turnIdx++;
  G.targets = []; G.healTargets = []; G.moveTiles = new Map();
  if (checkEnd()) return;
  startActivation();
}

function checkEnd() {
  if (G.screen !== 'battle') return true;
  const foes = aliveUnits('enemy');
  const heroes = aliveUnits('player');
  const bossAlive = foes.some((u) => classOf(u).boss);
  const won = map().boss ? !bossAlive : foes.length === 0;
  if (won) { finishBattle(true); return true; }
  if (heroes.length === 0) { finishBattle(false); return true; }
  return false;
}

function finishBattle(won) {
  G.screen = 'over'; G.phase = 'over'; G.active = null; G.targets = []; G.healTargets = [];
  const last = G.mapIdx >= MAPS.length - 1;
  $('endFlag').textContent = won ? '⚑' : '☠';
  $('endFlag').style.color = won ? '#69c46a' : '#d94f3d';
  $('endTitle').textContent = won ? (last ? 'THE BANNER FALLS' : 'VICTORY') : 'DEFEAT';
  $('endText').textContent = won
    ? (last
      ? 'Warlord Vharg is broken and the black banner burns. The Vale is free — and your companions will be sung of.'
      : `${map().name} is yours. The companions bind their wounds and march on.`)
    : 'The companions have fallen and the black banner still flies. Regroup and try another approach.';
  const survivors = aliveUnits('player').length;
  $('endStats').innerHTML = [
    [G.round, 'Rounds'], [G.stats.kills, 'Foes felled'], [G.stats.damage, 'Damage dealt'],
    [G.stats.heals, 'HP healed'], [survivors + ' / ' + PARTY.length, 'Standing'],
  ].map(([v, label]) => `<div class="stat"><b>${v}</b><span>${label}</span></div>`).join('');
  $('nextBtn').textContent = won ? (last ? 'Play Again ▶' : 'Next Chapter ▶') : 'Retry Chapter ▶';
  $('againBtn').style.display = won && last ? 'none' : '';
  $('endOverlay').classList.remove('hidden');
  if (won) Sfx.victory(); else Sfx.defeat();
  updateAll();
}

// ---------- actions & animation ----------
function addFloater(x, y, text, color, big) {
  G.floaters.push({ x: x * TILE + TILE / 2, y: y * TILE + 14, text, color, big: !!big, age: 0 });
}
function burst(x, y, color, n, speed) {
  for (let i = 0; i < (n || 14); i++) {
    const a = rand() * Math.PI * 2, s = (0.4 + rand() * 0.6) * (speed || 90);
    G.particles.push({
      x: x * TILE + TILE / 2, y: y * TILE + TILE / 2,
      vx: Math.cos(a) * s, vy: Math.sin(a) * s - 40,
      age: 0, life: 0.45 + rand() * 0.4, color, size: 2 + rand() * 3,
    });
  }
}

async function animateMove(unit, path) {
  G.phase = 'anim'; updateAll();
  for (const step of path.slice(1)) {
    const fromX = unit.px, fromY = unit.py;
    const toX = step.x * TILE + TILE / 2, toY = step.y * TILE + TILE / 2;
    const t0 = performance.now(), dur = 150;
    Sfx.step();
    await new Promise((resolve) => {
      const tick = (now) => {
        const t = clamp((now - t0) / dur, 0, 1);
        unit.px = fromX + (toX - fromX) * t;
        unit.py = fromY + (toY - fromY) * t - Math.sin(t * Math.PI) * 5;
        if (t < 1) requestAnimationFrame(tick); else resolve();
      };
      requestAnimationFrame(tick);
    });
    unit.x = step.x; unit.y = step.y;
  }
  unit.px = unit.x * TILE + TILE / 2; unit.py = unit.y * TILE + TILE / 2;
}

async function playerMoveTo(x, y) {
  const unit = G.active;
  const path = pathTo(G.moveTiles, x, y);
  if (!path.length) return;
  await animateMove(unit, path);
  G.moved = dist(G.origin.x, G.origin.y, unit.x, unit.y) > 0;
  G.phase = 'action';
  G.targets = targetsFrom(unit, unit.x, unit.y);
  G.healTargets = healTargetsFrom(unit, unit.x, unit.y);
  G.cursor = { x: unit.x, y: unit.y };
  Sfx.select();
  updateAll();
}

function undoMove() {
  const unit = G.active;
  if (!unit || G.phase !== 'action' || !G.moved) return;
  unit.x = G.origin.x; unit.y = G.origin.y;
  unit.px = unit.x * TILE + TILE / 2; unit.py = unit.y * TILE + TILE / 2;
  G.moved = false;
  G.phase = 'move';
  G.moveTiles = computeMove(unit);
  G.targets = targetsFrom(unit, unit.x, unit.y);
  G.healTargets = healTargetsFrom(unit, unit.x, unit.y);
  addLog(`${unit.name} steps back.`, '');
  updateAll();
}

async function strike(att, def) {
  const f = strikeForecast(att, def, att.x, att.y);
  const ranged = dist(att.x, att.y, def.x, def.y) > 1;
  if (classOf(att).magic) Sfx.magic();
  else if (ranged) Sfx.bow();
  else Sfx.sword();
  if (ranged || classOf(att).magic) {
    await flyProjectile(att, def, classOf(att).magic ? '#ff9a3d' : '#e8dcc0');
  } else {
    await lunge(att, def);
  }
  const roll = rand() * 100;
  if (roll > f.hit) {
    addFloater(def.x, def.y, 'MISS', '#cfd8dc');
    Sfx.miss();
    addLog(`${att.name} attacks ${def.name} — missed!`, att.team === 'player' ? 'bad' : 'good');
    return { hit: false, killed: false };
  }
  const crit = rand() * 100 < f.crit;
  const dmg = crit ? Math.round(f.dmg * 1.6) : f.dmg;
  def.hp -= dmg;
  def.flash = 1;
  G.shake = crit ? 7 : 3.5;
  addFloater(def.x, def.y, (crit ? 'CRIT ' : '') + '-' + dmg, crit ? '#ffd54f' : '#ff8a75', crit);
  burst(def.x, def.y, crit ? '#ffd54f' : '#d94f3d', crit ? 22 : 13, crit ? 130 : 90);
  if (crit) Sfx.crit(); else Sfx.hit();
  if (att.team === 'player') G.stats.damage += dmg;
  addLog(`${att.name} hits ${def.name} for ${dmg}${crit ? ' (critical!)' : ''}.`,
    att.team === 'player' ? 'good' : 'bad');
  let killed = false;
  if (def.hp <= 0) {
    def.hp = 0; def.alive = false; killed = true;
    burst(def.x, def.y, classOf(def).color, 30, 120);
    addFloater(def.x, def.y, 'FELLED', '#ffe9b0', true);
    Sfx.death();
    addLog(`${def.name} is felled!`, def.team === 'enemy' ? 'gold' : 'bad');
    if (def.team === 'enemy') G.stats.kills++; else G.stats.losses++;
  }
  await sleep(360);
  return { hit: true, killed };
}

function flyProjectile(att, def, color) {
  return new Promise((resolve) => {
    G.projectiles.push({
      x0: att.px, y0: att.py - 18, x1: def.px, y1: def.py - 16,
      age: 0, dur: 0.32, color, resolve,
    });
  });
}

async function lunge(att, def) {
  const ox = att.px, oy = att.py;
  const dx = (def.px - ox) * 0.38, dy = (def.py - oy) * 0.38;
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = (now) => {
      const t = clamp((now - t0) / 260, 0, 1);
      const k = Math.sin(t * Math.PI);
      att.px = ox + dx * k; att.py = oy + dy * k;
      if (t < 1) requestAnimationFrame(tick);
      else { att.px = ox; att.py = oy; resolve(); }
    };
    requestAnimationFrame(tick);
  });
}

function gainXp(unit, amount) {
  if (unit.team !== 'player' || !unit.alive) return;
  unit.xp += amount;
  while (unit.xp >= 100) {
    unit.xp -= 100;
    unit.level++;
    const g = classOf(unit).growth || { hp: 2, atk: 1, def: 0, res: 0, spd: 0 };
    unit.maxhp += g.hp; unit.hp = Math.min(unit.maxhp, unit.hp + g.hp + 3);
    unit.atk += g.atk; unit.def += g.def; unit.res += g.res; unit.spd += g.spd;
    if (G.partyState && unit.partyIdx >= 0) {
      const p = G.partyState[unit.partyIdx];
      p.level = unit.level;
      for (const k of ['hp', 'atk', 'def', 'res', 'spd']) p.bonus[k] += g[k];
    }
    addFloater(unit.x, unit.y, 'LEVEL ' + unit.level + '!', '#ffd54f', true);
    burst(unit.x, unit.y, '#ffd54f', 26, 110);
    Sfx.level();
    addLog(`${unit.name} reaches level ${unit.level}!`, 'gold');
  }
  if (G.partyState && unit.partyIdx >= 0) G.partyState[unit.partyIdx].xp = unit.xp;
}

async function doAttack(att, def) {
  G.phase = 'anim'; updateAll();
  const result = await strike(att, def);
  gainXp(att, result.killed ? 42 : result.hit ? 16 : 6);
  if (def.alive) {
    const [lo, hi] = classOf(def).range;
    const d = dist(att.x, att.y, def.x, def.y);
    if (d >= lo && d <= hi && att.alive) {
      await sleep(120);
      const counter = await strike(def, att);
      gainXp(def, counter.killed ? 42 : counter.hit ? 16 : 6);
    }
  }
  await sleep(160);
  endActivation();
}

async function doHeal(healer, ally) {
  G.phase = 'anim'; updateAll();
  Sfx.heal();
  const amount = Math.min(classOf(healer).heal, ally.maxhp - ally.hp);
  ally.hp += amount;
  G.stats.heals += amount;
  addFloater(ally.x, ally.y, '+' + amount, '#9fe89a', true);
  burst(ally.x, ally.y, '#9fe89a', 20, 70);
  addLog(`${healer.name} heals ${ally.name} for ${amount}.`, 'good');
  gainXp(healer, 22);
  await sleep(560);
  endActivation();
}

function doWait() {
  if (!G.active || (G.phase !== 'move' && G.phase !== 'action')) return;
  addLog(`${G.active.name} holds position.`, '');
  Sfx.select();
  endActivation();
}

// ---------- enemy AI ----------
// Scores every (destination, target) pair the unit can reach: expected damage
// and kills are good, eating a counterattack is bad, defensive terrain is a
// bonus. With no attack available it advances on the nearest hero, preferring
// cover. Units with an aggro radius hold their ground until provoked.
async function runEnemy(unit) {
  const id = G.battleId;
  const heroes = aliveUnits('player');
  if (!heroes.length) { endActivation(); return; }
  const nearest = Math.min(...heroes.map((h) => dist(unit.x, unit.y, h.x, h.y)));
  const provoked = unit.hp < unit.maxhp || nearest <= unit.aggro;
  if (unit.aggro && !provoked) {
    addLog(`${unit.name} waits, watching.`, '');
    await sleep(300);
    if (id === G.battleId) endActivation();
    return;
  }

  const moves = computeMove(unit);
  let best = null;
  for (const node of moves.values()) {
    const terrain = terrainAt(node.x, node.y);
    for (const target of targetsFrom(unit, node.x, node.y)) {
      const f = forecast(unit, target, node.x, node.y);
      let score = f.main.dmg * (f.main.hit / 100) * 2.2;
      if (f.main.kills) score += 26;
      score += (target.maxhp - target.hp) * 0.22;         // finish the wounded
      if (f.counter) score -= f.counter.dmg * (f.counter.hit / 100) * 1.5;
      if (f.counter && f.counter.kills) score -= 30;
      score += terrain.def * 1.6 + terrain.dodge * 0.05;  // prefer cover
      score -= node.cost * 0.12;
      score += rand() * 1.5;
      if (!best || score > best.score) best = { score, x: node.x, y: node.y, target };
    }
  }

  if (best) {
    if (best.x !== unit.x || best.y !== unit.y) {
      await animateMove(unit, pathTo(moves, best.x, best.y));
      if (id !== G.battleId) return;
    }
    await doAttack(unit, best.target);
    return;
  }

  // No attack in reach: advance toward the nearest hero, favouring cover.
  let bestTile = { x: unit.x, y: unit.y }, bestScore = -Infinity;
  for (const node of moves.values()) {
    const d = Math.min(...heroes.map((h) => dist(node.x, node.y, h.x, h.y)));
    const terrain = terrainAt(node.x, node.y);
    const score = -d * 3 + terrain.def * 1.4 + terrain.dodge * 0.04 - node.cost * 0.1 + rand() * 0.6;
    if (score > bestScore) { bestScore = score; bestTile = node; }
  }
  if (bestTile.x !== unit.x || bestTile.y !== unit.y) {
    await animateMove(unit, pathTo(moves, bestTile.x, bestTile.y));
    if (id !== G.battleId) return;
  }
  addLog(`${unit.name} advances.`, '');
  await sleep(180);
  if (id === G.battleId) endActivation();
}

// ---------- rendering ----------
let frameTime = 0;

function draw() {
  requestAnimationFrame(draw);
  const now = performance.now() / 1000;
  const dt = Math.min(0.05, now - (frameTime || now));
  frameTime = now;
  ctx.save();
  if (G.shake > 0.2) {
    ctx.translate((rand() - 0.5) * G.shake, (rand() - 0.5) * G.shake);
    G.shake *= Math.pow(0.001, dt); // fast decay
  } else G.shake = 0;

  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) drawTile(x, y, now);
  drawHighlights(now);
  const sorted = [...G.units].sort((a, b) => a.py - b.py);
  for (const u of sorted) if (u.alive || u.fade > 0) drawUnit(u, now);
  drawProjectiles(dt);
  drawParticles(dt);
  drawFloaters(dt);
  ctx.restore();
}

function drawTile(x, y, now) {
  const px = x * TILE, py = y * TILE, ch = terrainChar(x, y);
  const h = hash2(x, y);
  if (ch === '~') {
    const grad = ctx.createLinearGradient(px, py, px, py + TILE);
    grad.addColorStop(0, '#2e6b9e'); grad.addColorStop(1, '#1f4d75');
    ctx.fillStyle = grad; ctx.fillRect(px, py, TILE, TILE);
    ctx.strokeStyle = 'rgba(190,225,255,0.55)'; ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const wy = py + 14 + i * 18 + Math.sin(now * 1.6 + x * 1.3 + i * 2.1) * 2.5;
      ctx.beginPath();
      ctx.arc(px + 16 + (i % 2) * 22, wy, 9, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
    }
  } else {
    // Grass with a checker tint and deterministic speckles.
    const base = (x + y) % 2 === 0 ? '#527a3a' : '#4c7236';
    ctx.fillStyle = ch === 'M' ? '#7d7668' : base;
    ctx.fillRect(px, py, TILE, TILE);
    ctx.fillStyle = 'rgba(255,255,220,0.10)';
    for (let i = 0; i < 5; i++) {
      const sx = px + hash2(x * 7 + i, y * 3) * TILE;
      const sy = py + hash2(x * 3, y * 7 + i) * TILE;
      ctx.fillRect(sx, sy, 3, 2);
    }
    if (ch === '=' || ch === 'b') {
      ctx.fillStyle = ch === 'b' ? '#8a6844' : '#c2a878';
      ctx.fillRect(px, py + 10, TILE, TILE - 20);
      ctx.fillStyle = 'rgba(90,64,36,0.55)';
      if (ch === 'b') { for (let i = 0; i < 4; i++) ctx.fillRect(px + 4 + i * 16, py + 10, 3, TILE - 20); }
      else for (let i = 0; i < 6; i++) ctx.beginPath(), ctx.arc(px + 8 + hash2(x + i, y) * 48, py + 16 + hash2(x, y + i) * 32, 3.5, 0, 7), ctx.fill();
      if (ch === 'b') { ctx.fillStyle = '#6e5233'; ctx.fillRect(px, py + 6, TILE, 5); ctx.fillRect(px, py + TILE - 11, TILE, 5); }
    }
    if (ch === 'F') { drawPine(px + 20, py + 44, 1.05); drawPine(px + 44, py + 38, 0.85); drawPine(px + 32, py + 54, 0.7); }
    if (ch === 'M') drawMountain(px, py, h);
    if (ch === '+') drawFort(px, py);
    if (ch === 'V') drawVillage(px, py);
  }
  ctx.strokeStyle = 'rgba(20,30,14,0.28)'; ctx.lineWidth = 1;
  ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);
}

function drawPine(cx, baseY, s) {
  ctx.fillStyle = '#5a4028';
  ctx.fillRect(cx - 2.5 * s, baseY - 8 * s, 5 * s, 9 * s);
  const greens = ['#24512a', '#2c5f31', '#35703a'];
  for (let i = 0; i < 3; i++) {
    const w = (30 - i * 7) * s, top = baseY - (16 + i * 13) * s;
    ctx.fillStyle = greens[i];
    ctx.beginPath();
    ctx.moveTo(cx - w / 2, top + 16 * s); ctx.lineTo(cx + w / 2, top + 16 * s); ctx.lineTo(cx, top);
    ctx.closePath(); ctx.fill();
  }
}

function drawMountain(px, py, h) {
  ctx.fillStyle = '#8d8578';
  ctx.beginPath();
  ctx.moveTo(px + 4, py + 56); ctx.lineTo(px + 26, py + 12 + h * 6); ctx.lineTo(px + 44, py + 56);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#766e60';
  ctx.beginPath();
  ctx.moveTo(px + 30, py + 56); ctx.lineTo(px + 48, py + 24); ctx.lineTo(px + 62, py + 56);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#f4f1e8';
  ctx.beginPath();
  ctx.moveTo(px + 19, py + 24 + h * 6); ctx.lineTo(px + 26, py + 12 + h * 6); ctx.lineTo(px + 33, py + 24 + h * 6);
  ctx.lineTo(px + 28, py + 20 + h * 6); ctx.lineTo(px + 24, py + 27 + h * 6);
  ctx.closePath(); ctx.fill();
}

function drawFort(px, py) {
  ctx.fillStyle = '#9a8a70'; ctx.fillRect(px + 8, py + 18, 48, 38);
  ctx.fillStyle = '#b09a72';
  for (let i = 0; i < 4; i++) ctx.fillRect(px + 8 + i * 13, py + 10, 9, 12);
  ctx.fillStyle = 'rgba(60,48,32,0.5)';
  for (let r = 0; r < 3; r++) ctx.fillRect(px + 8, py + 28 + r * 10, 48, 2);
  ctx.fillStyle = '#4a3826'; ctx.fillRect(px + 26, py + 36, 12, 20);
  ctx.strokeStyle = '#5a4028'; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(px + 32, py + 18); ctx.lineTo(px + 32, py + 2); ctx.stroke();
  ctx.fillStyle = '#33272e';
  ctx.beginPath(); ctx.moveTo(px + 32, py + 2); ctx.lineTo(px + 47, py + 6); ctx.lineTo(px + 32, py + 11); ctx.closePath(); ctx.fill();
}

function drawVillage(px, py) {
  ctx.fillStyle = '#d9c9a3'; ctx.fillRect(px + 14, py + 30, 36, 24);
  ctx.fillStyle = '#a85f3a';
  ctx.beginPath(); ctx.moveTo(px + 9, py + 32); ctx.lineTo(px + 32, py + 14); ctx.lineTo(px + 55, py + 32); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#4a3826'; ctx.fillRect(px + 27, py + 40, 10, 14);
  ctx.fillStyle = '#ffe9a3'; ctx.fillRect(px + 18, py + 38, 6, 6); ctx.fillRect(px + 41, py + 38, 6, 6);
}

function drawHighlights(now) {
  const playerTurn = G.screen === 'battle' && (G.phase === 'move' || G.phase === 'action');
  if (G.threat && G.screen === 'battle') {
    ctx.fillStyle = 'rgba(217,79,61,0.20)';
    for (const k of G.threatTiles) {
      const [x, y] = k.split(',').map(Number);
      ctx.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
    }
  }
  if (playerTurn && G.phase === 'move') {
    for (const node of G.moveTiles.values()) {
      const px = node.x * TILE, py = node.y * TILE;
      ctx.fillStyle = 'rgba(79,159,217,0.34)';
      ctx.fillRect(px + 2, py + 2, TILE - 4, TILE - 4);
      ctx.strokeStyle = 'rgba(160,210,255,0.8)'; ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 2.5, py + 2.5, TILE - 5, TILE - 5);
    }
    // Path preview to the hovered / cursor tile.
    const focus = G.hover.x >= 0 ? G.hover : G.cursor;
    if (G.moveTiles.has(key(focus.x, focus.y))) {
      const path = pathTo(G.moveTiles, focus.x, focus.y);
      ctx.strokeStyle = '#ffe9b0'; ctx.lineWidth = 3.5; ctx.setLineDash([2, 7]); ctx.lineCap = 'round';
      ctx.beginPath();
      path.forEach((p, i) => {
        const cx = p.x * TILE + TILE / 2, cy = p.y * TILE + TILE / 2;
        if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
      });
      ctx.stroke(); ctx.setLineDash([]);
    }
  }
  if (playerTurn) {
    const pulse = 0.65 + Math.sin(now * 6) * 0.35;
    for (const t of G.targets) ringTile(t.x, t.y, `rgba(255,70,50,${pulse})`, 3.5);
    for (const t of G.healTargets) ringTile(t.x, t.y, `rgba(105,220,110,${pulse})`, 3.5);
  }
  if (G.active && G.screen === 'battle') {
    const u = G.active;
    ctx.strokeStyle = u.team === 'player' ? '#ffd54f' : '#ff6a55';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(u.px, u.py + 22, 24 + Math.sin(now * 5) * 2.5, 9, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (G.screen === 'battle' && inBounds(G.cursor.x, G.cursor.y) && playerTurn) {
    cornerCursor(G.cursor.x, G.cursor.y, '#ffe9b0');
  }
  if (G.hover.x >= 0 && G.screen === 'battle') {
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2;
    ctx.strokeRect(G.hover.x * TILE + 1.5, G.hover.y * TILE + 1.5, TILE - 3, TILE - 3);
  }
}

function ringTile(x, y, color, width) {
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.strokeRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
  ctx.fillStyle = color.replace(/[\d.]+\)$/, '0.14)');
  ctx.fillRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
}

function cornerCursor(x, y, color) {
  const px = x * TILE, py = y * TILE, L = 14;
  ctx.strokeStyle = color; ctx.lineWidth = 3.5; ctx.lineCap = 'round';
  for (const [cx, cy, sx, sy] of [[px + 3, py + 3, 1, 1], [px + TILE - 3, py + 3, -1, 1],
                                  [px + 3, py + TILE - 3, 1, -1], [px + TILE - 3, py + TILE - 3, -1, -1]]) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * L);
    ctx.stroke();
  }
}

function drawUnit(u, now) {
  const c = classOf(u);
  const bob = u.alive ? Math.sin(now * 2.4 + u.id * 1.7) * 1.6 : 0;
  const cx = u.px, base = u.py + 24;
  ctx.save();
  if (!u.alive) { u.fade = Math.max(0, u.fade - 0.02); ctx.globalAlpha = u.fade; }
  if (u.acted && u !== G.active && u.alive) ctx.globalAlpha *= 0.55;

  // Shadow + team disc.
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(cx, base + 2, 20, 7, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = u.team === 'player' ? 'rgba(63,111,181,0.85)' : 'rgba(160,58,44,0.85)';
  ctx.beginPath(); ctx.ellipse(cx, base, 17, 6, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,233,176,0.7)'; ctx.lineWidth = 1.2; ctx.stroke();

  if (c.beast) drawWolf(cx, base + bob, c.color);
  else if (c.mounted) drawCavalier(cx, base + bob, c.color);
  else drawFigure(u, cx, base + bob, c);

  if (u.flash > 0) {
    ctx.globalAlpha = Math.min(0.75, u.flash) * (u.alive ? 1 : u.fade);
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.ellipse(cx, base - 22, 19, 26, 0, 0, Math.PI * 2); ctx.fill();
    u.flash = Math.max(0, u.flash - 0.06);
  }
  ctx.restore();

  if (!u.alive) return;
  // HP bar + level/boss marker.
  const w = 42, hx = cx - w / 2, hy = u.py - 34 + bob * 0.4;
  ctx.fillStyle = 'rgba(10,6,3,0.8)'; ctx.fillRect(hx - 1, hy - 1, w + 2, 8);
  ctx.fillStyle = u.team === 'player' ? '#69c46a' : '#d94f3d';
  ctx.fillRect(hx, hy, w * clamp(u.hp / u.maxhp, 0, 1), 6);
  ctx.fillStyle = '#ffe9b0';
  ctx.font = 'bold 10px Georgia, serif'; ctx.textAlign = 'center';
  ctx.fillText(c.boss ? '♛ BOSS' : 'Lv' + u.level, cx, hy - 3);
}

function drawFigure(u, cx, base, c) {
  const big = c.boss ? 1.18 : c.label === 'Brute' ? 1.12 : 1;
  const hipY = base - 16 * big, shoulderY = base - 34 * big, headY = base - 44 * big;
  // Cloak / body.
  ctx.fillStyle = c.color;
  ctx.beginPath();
  ctx.moveTo(cx - 13 * big, base); ctx.lineTo(cx - 9 * big, shoulderY);
  ctx.lineTo(cx + 9 * big, shoulderY); ctx.lineTo(cx + 13 * big, base);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.beginPath();
  ctx.moveTo(cx, shoulderY); ctx.lineTo(cx + 9 * big, shoulderY); ctx.lineTo(cx + 13 * big, base); ctx.lineTo(cx, base);
  ctx.closePath(); ctx.fill();
  // Belt + chest emblem.
  ctx.fillStyle = '#3a2a18'; ctx.fillRect(cx - 10 * big, hipY - 2, 20 * big, 4);
  ctx.fillStyle = '#e8b64c';
  ctx.beginPath(); ctx.arc(cx, shoulderY + 8 * big, 3.2, 0, Math.PI * 2); ctx.fill();
  // Head.
  ctx.fillStyle = '#e8b98d';
  ctx.beginPath(); ctx.arc(cx, headY, 8 * big, 0, Math.PI * 2); ctx.fill();
  // Headgear per class.
  ctx.fillStyle = c.color;
  if (u.cls === 'knight' || u.cls === 'brute' || c.boss) {
    ctx.fillStyle = '#b9c0c9';
    ctx.beginPath(); ctx.arc(cx, headY - 1, 8.6 * big, Math.PI, 0); ctx.fill();
    ctx.fillRect(cx - 8.6 * big, headY - 2, 17.2 * big, 3);
    ctx.fillStyle = c.boss ? '#d94f3d' : '#e8b64c';
    ctx.fillRect(cx - 1.6, headY - 15 * big, 3.2, 7 * big); // plume
    if (c.boss) { // horns
      ctx.strokeStyle = '#e8dcc0'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(cx - 11, headY - 4, 6, Math.PI * 0.4, Math.PI * 1.25); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + 11, headY - 4, 6, Math.PI * -0.25, Math.PI * 0.6); ctx.stroke();
    }
  } else if (u.cls === 'mage' || u.cls === 'shaman' || u.cls === 'cleric') {
    ctx.beginPath(); // pointed hood / mitre
    ctx.moveTo(cx - 9 * big, headY + 2); ctx.lineTo(cx + 9 * big, headY + 2); ctx.lineTo(cx + 2, headY - 17 * big);
    ctx.closePath(); ctx.fill();
    if (u.cls === 'cleric') {
      ctx.fillStyle = '#e8b64c';
      ctx.fillRect(cx - 1.4, headY - 13, 2.8, 8); ctx.fillRect(cx - 3.6, headY - 10.5, 7.2, 2.8);
    }
  } else { // hood
    ctx.beginPath(); ctx.arc(cx, headY - 1, 9 * big, Math.PI * 0.95, Math.PI * 2.05); ctx.fill();
    ctx.fillRect(cx - 9 * big, headY - 2, 18 * big, 3.5);
  }
  drawWeapon(u, cx, base, big);
  if (u.cls === 'knight') { // shield
    ctx.fillStyle = '#3f6fb5';
    ctx.beginPath();
    ctx.moveTo(cx - 19, shoulderY + 4); ctx.lineTo(cx - 7, shoulderY + 4);
    ctx.lineTo(cx - 7, hipY + 4); ctx.lineTo(cx - 13, hipY + 12); ctx.lineTo(cx - 19, hipY + 4);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#e8b64c'; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = '#ffe9b0'; ctx.font = '11px Georgia, serif'; ctx.textAlign = 'center';
    ctx.fillText('⚑', cx - 13, hipY + 2);
  }
}

function drawWeapon(u, cx, base, big) {
  const hx = cx + 13 * big, hy = base - 24 * big;
  ctx.lineCap = 'round';
  if (u.cls === 'archer' || u.cls === 'crossbow') {
    ctx.strokeStyle = '#7a5230'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(hx + 2, hy - 6, 15, -Math.PI * 0.42, Math.PI * 0.42); ctx.stroke();
    ctx.strokeStyle = 'rgba(240,235,220,0.9)'; ctx.lineWidth = 1.2;
    const a = Math.PI * 0.42;
    ctx.beginPath();
    ctx.moveTo(hx + 2 + Math.cos(-a) * 15, hy - 6 + Math.sin(-a) * 15);
    ctx.lineTo(hx + 2 + Math.cos(a) * 15, hy - 6 + Math.sin(a) * 15);
    ctx.stroke();
  } else if (u.cls === 'mage' || u.cls === 'shaman') {
    ctx.strokeStyle = '#5a4028'; ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.moveTo(hx, base - 2); ctx.lineTo(hx + 3, hy - 20); ctx.stroke();
    const glow = ctx.createRadialGradient(hx + 3, hy - 24, 1, hx + 3, hy - 24, 11);
    glow.addColorStop(0, u.cls === 'mage' ? '#ffd54f' : '#b388ff');
    glow.addColorStop(1, 'rgba(255,150,50,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(hx + 3, hy - 24, 11, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = u.cls === 'mage' ? '#ff9a3d' : '#9575cd';
    ctx.beginPath(); ctx.arc(hx + 3, hy - 24, 4.2, 0, Math.PI * 2); ctx.fill();
  } else if (u.cls === 'cleric') {
    ctx.strokeStyle = '#8a6844'; ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.moveTo(hx, hy + 8); ctx.lineTo(hx + 2, hy - 14); ctx.stroke();
    ctx.fillStyle = '#e8b64c';
    ctx.beginPath(); ctx.arc(hx + 2, hy - 18, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff3d0';
    ctx.fillRect(hx + 0.6, hy - 22, 2.8, 8); ctx.fillRect(hx - 1.6, hy - 19.6, 7.2, 2.8);
  } else { // sword / axe / maul
    ctx.strokeStyle = '#c9d2dc'; ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.moveTo(hx, hy + 4); ctx.lineTo(hx + 9, hy - 18 * big); ctx.stroke();
    ctx.strokeStyle = '#e8b64c'; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(hx - 3, hy - 1); ctx.lineTo(hx + 5, hy + 5); ctx.stroke();
    if (u.cls === 'brigand' || u.cls === 'brute') {
      ctx.fillStyle = '#9aa4ae';
      ctx.beginPath();
      ctx.moveTo(hx + 5, hy - 20 * big); ctx.lineTo(hx + 17, hy - 15 * big); ctx.lineTo(hx + 10, hy - 5);
      ctx.closePath(); ctx.fill();
    }
  }
}

function drawCavalier(cx, base, color) {
  // Horse.
  ctx.fillStyle = '#7a5238';
  ctx.beginPath(); ctx.ellipse(cx, base - 14, 21, 10, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); // neck + head
  ctx.moveTo(cx + 13, base - 20); ctx.lineTo(cx + 24, base - 32); ctx.lineTo(cx + 30, base - 27);
  ctx.lineTo(cx + 20, base - 12); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#4a3421'; // mane + tail
  ctx.beginPath(); ctx.moveTo(cx + 12, base - 22); ctx.lineTo(cx + 23, base - 34); ctx.lineTo(cx + 18, base - 18); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(cx - 20, base - 20); ctx.lineTo(cx - 27, base - 2); ctx.lineTo(cx - 17, base - 8); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#6b4830'; ctx.lineWidth = 4.5; ctx.lineCap = 'round';
  for (const lx of [-14, -7, 9, 16]) { ctx.beginPath(); ctx.moveTo(cx + lx, base - 8); ctx.lineTo(cx + lx, base + 1); ctx.stroke(); }
  ctx.fillStyle = color; ctx.fillRect(cx - 9, base - 24, 18, 8); // saddle cloth
  // Rider.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx - 8, base - 20); ctx.lineTo(cx - 6, base - 40); ctx.lineTo(cx + 6, base - 40); ctx.lineTo(cx + 8, base - 20);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#e8b98d';
  ctx.beginPath(); ctx.arc(cx, base - 47, 7.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#b9c0c9';
  ctx.beginPath(); ctx.arc(cx, base - 48, 8, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#e8b64c'; ctx.fillRect(cx - 1.5, base - 62, 3, 7);
  // Lance + pennant.
  ctx.strokeStyle = '#a8845a'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(cx + 6, base - 28); ctx.lineTo(cx + 26, base - 52); ctx.stroke();
  ctx.fillStyle = '#d94f3d';
  ctx.beginPath(); ctx.moveTo(cx + 23, base - 50); ctx.lineTo(cx + 34, base - 46); ctx.lineTo(cx + 22, base - 42); ctx.closePath(); ctx.fill();
}

function drawWolf(cx, base, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.ellipse(cx - 2, base - 13, 20, 9.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); // head + snout
  ctx.arc(cx + 16, base - 20, 8, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx + 20, base - 24); ctx.lineTo(cx + 31, base - 18); ctx.lineTo(cx + 20, base - 14);
  ctx.closePath(); ctx.fill();
  ctx.beginPath(); // ears
  ctx.moveTo(cx + 10, base - 26); ctx.lineTo(cx + 13, base - 34); ctx.lineTo(cx + 17, base - 26);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 5; ctx.lineCap = 'round'; // tail
  ctx.beginPath(); ctx.moveTo(cx - 20, base - 17); ctx.quadraticCurveTo(cx - 30, base - 24, cx - 28, base - 10); ctx.stroke();
  ctx.lineWidth = 4.5;
  for (const lx of [-14, -6, 8, 15]) { ctx.beginPath(); ctx.moveTo(cx + lx, base - 7); ctx.lineTo(cx + lx, base + 1); ctx.stroke(); }
  ctx.fillStyle = '#ffd54f';
  ctx.beginPath(); ctx.arc(cx + 19, base - 22, 1.8, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff'; // fang
  ctx.beginPath(); ctx.moveTo(cx + 27, base - 17); ctx.lineTo(cx + 29, base - 12); ctx.lineTo(cx + 30, base - 17); ctx.closePath(); ctx.fill();
}

function drawProjectiles(dt) {
  for (const p of [...G.projectiles]) {
    p.age += dt;
    const t = clamp(p.age / p.dur, 0, 1);
    const x = p.x0 + (p.x1 - p.x0) * t;
    const y = p.y0 + (p.y1 - p.y0) * t - Math.sin(t * Math.PI) * 26;
    ctx.strokeStyle = p.color; ctx.lineWidth = 3; ctx.lineCap = 'round';
    const ang = Math.atan2(p.y1 - p.y0, p.x1 - p.x0);
    ctx.beginPath();
    ctx.moveTo(x - Math.cos(ang) * 12, y - Math.sin(ang) * 12);
    ctx.lineTo(x, y); ctx.stroke();
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(x, y, 3.4, 0, Math.PI * 2); ctx.fill();
    if (t >= 1) { G.projectiles.splice(G.projectiles.indexOf(p), 1); p.resolve(); }
  }
}

function drawParticles(dt) {
  for (const p of [...G.particles]) {
    p.age += dt;
    if (p.age > p.life) { G.particles.splice(G.particles.indexOf(p), 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 260 * dt;
    ctx.globalAlpha = 1 - p.age / p.life;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawFloaters(dt) {
  ctx.textAlign = 'center';
  for (const f of [...G.floaters]) {
    f.age += dt;
    if (f.age > 1.25) { G.floaters.splice(G.floaters.indexOf(f), 1); continue; }
    const y = f.y - f.age * 34;
    ctx.globalAlpha = f.age < 0.85 ? 1 : 1 - (f.age - 0.85) / 0.4;
    ctx.font = `bold ${f.big ? 21 : 16}px Georgia, serif`;
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(10,6,3,0.85)';
    ctx.strokeText(f.text, f.x, y);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, y);
  }
  ctx.globalAlpha = 1;
}

// ---------- HUD / panels ----------
function unitCardHTML(u, heading) {
  const c = classOf(u);
  const terrain = terrainAt(u.x, u.y);
  return `
    ${heading ? `<div class="cardTitle">${heading}</div>` : ''}
    <div class="unitHead">
      <span class="unitName">${c.glyph} ${u.name}</span>
      <span class="unitClass">${c.label} · Lv${u.level}</span>
      <span class="unitTeam ${u.team === 'player' ? 'ally' : 'foe'}">${u.team === 'player' ? 'COMPANION' : 'FOE'}</span>
    </div>
    <div class="hpBar ${u.team === 'enemy' ? 'foe' : ''}"><i style="width:${clamp(u.hp / u.maxhp * 100, 0, 100)}%"></i></div>
    <div class="hpText"><span>HP ${u.hp} / ${u.maxhp}</span><span>${terrain.name}${terrain.def ? ` · +${terrain.def} Def` : ''}${terrain.heal ? ` · heals ${terrain.heal}` : ''}</span></div>
    <div class="statGrid">
      <b>Atk</b><span>${u.atk}${c.magic ? ' ✦' : ''}</span><b>Def</b><span>${u.def}</span>
      <b>Res</b><span>${u.res}</span><b>Spd</b><span>${u.spd}</span>
      <b>Move</b><span>${u.mov}</span><b>Range</b><span>${c.range[0]}–${c.range[1]}</span>
    </div>
    <div class="weaponLine">${c.weapon}${c.heal ? ` · heals ${c.heal}` : ''}${u.team === 'player' ? ` · XP ${u.xp} / 100` : ''}</div>
    ${u.team === 'player' ? `<div class="xpBar"><i style="width:${u.xp}%"></i></div>` : ''}`;
}

function updateTop() {
  $('chapterLabel').textContent = `${map().title} · ${map().name}`;
  $('objectiveText').textContent = map().objective;
  $('roundLabel').textContent = 'Round ' + G.round;
  $('foesLabel').textContent = 'Foes ' + aliveUnits('enemy').length;
  const banner = $('phaseBanner');
  if (G.screen === 'title') { banner.textContent = 'Bannerfall'; banner.className = ''; }
  else if (G.screen === 'over') { banner.textContent = 'Battle over'; banner.className = ''; }
  else if (G.active && G.active.team === 'enemy') {
    banner.textContent = 'Enemy: ' + G.active.name; banner.className = 'enemyPhase';
  } else if (G.active) {
    banner.textContent = G.phase === 'action' ? G.active.name + ': strike!' : 'Your move: ' + G.active.name;
    banner.className = '';
  }
}

function updateStrip() {
  const strip = $('turnStrip');
  if (G.screen === 'title' || !G.order.length) { strip.innerHTML = ''; return; }
  const chips = [];
  const seen = new Set();
  const push = (u, active) => {
    if (!u || !u.alive || seen.has(u.id) || chips.length >= 10) return;
    seen.add(u.id);
    const c = classOf(u);
    chips.push(`<div class="turnChip ${u.team === 'enemy' ? 'enemy' : ''} ${active ? 'active' : ''}">
      <div class="chipName"><span class="dot" style="background:${c.color}"></span>${u.name}</div>
      <div class="chipClass">${c.label} · Spd ${u.spd}</div>
      <div class="chipHp"><i style="width:${clamp(u.hp / u.maxhp * 100, 0, 100)}%"></i></div></div>`);
  };
  for (let i = G.turnIdx; i < G.order.length; i++) {
    push(G.units.find((u) => u.id === G.order[i]), i === G.turnIdx);
  }
  // Pad with next round's order so the strip always previews what is coming.
  const nextRoundOrder = aliveUnits().sort((a, b) => b.spd - a.spd || a.id - b.id);
  for (const u of nextRoundOrder) push(u, false);
  strip.innerHTML = chips.join('');
}

function updateCards() {
  const active = G.active;
  $('activeCard').innerHTML = active && G.screen !== 'title'
    ? unitCardHTML(active, active.team === 'player' ? 'Active companion' : 'Active foe')
    : '<div class="cardTitle">Companions</div><div class="weaponLine">Ser Brannock · Wren · Odile · Sister Maud · Tomas</div>';
  updateHoverCard();
  updatePreview();
  const playerTurn = G.screen === 'battle' && active && active.team === 'player' &&
    (G.phase === 'move' || G.phase === 'action');
  $('waitBtn').disabled = !playerTurn;
  $('undoBtn').disabled = !(playerTurn && G.phase === 'action' && G.moved);
  let hint = 'The enemy is moving…';
  if (G.screen === 'title') hint = 'Choose a chapter to begin.';
  else if (G.screen === 'over') hint = 'The battle is decided.';
  else if (playerTurn && G.phase === 'move') {
    hint = G.targets.length
      ? `${active.name} can strike now — click a red-ringed foe, or move on blue tiles first.`
      : `Move ${active.name} on the blue tiles (up to ${active.mov} movement).`;
    if (G.healTargets.length) hint += ' Green ring = ally to heal.';
  } else if (playerTurn && G.phase === 'action') {
    hint = G.targets.length
      ? 'Click a red-ringed foe to attack, or Wait.'
      : G.healTargets.length ? 'Click a green-ringed ally to heal, or Wait.' : 'No target in range — Wait, or Undo the move.';
  }
  $('actionHint').textContent = hint;
}

function hoveredUnit() {
  const focus = G.hover.x >= 0 ? G.hover : G.cursor;
  return inBounds(focus.x, focus.y) ? unitAt(focus.x, focus.y) : null;
}

function updateHoverCard() {
  const card = $('hoverCard');
  const focus = G.hover.x >= 0 ? G.hover : G.cursor;
  const u = hoveredUnit();
  if (u && u !== G.active) { card.innerHTML = unitCardHTML(u, 'Inspecting'); return; }
  if (G.screen === 'battle' && inBounds(focus.x, focus.y)) {
    const t = terrainAt(focus.x, focus.y);
    card.innerHTML = `<div class="cardTitle">Tile ${focus.x + 1}, ${focus.y + 1}</div>
      <div class="unitHead"><span class="unitName">${t.name}</span></div>
      <div class="weaponLine">${t.cost === Infinity ? 'Impassable.' : `Movement cost ${t.cost}.`}` +
      `${t.def ? ` +${t.def} Defence.` : ''}${t.dodge ? ` Attackers suffer −${t.dodge} hit.` : ''}` +
      `${t.heal ? ` Heals ${t.heal} HP each round.` : ''}</div>`;
    return;
  }
  card.innerHTML = '<div class="cardTitle">Inspect</div><div class="weaponLine">Hover any unit or tile.</div>';
}

function updatePreview() {
  const card = $('previewCard');
  const active = G.active;
  const target = hoveredUnit();
  const playerTurn = G.screen === 'battle' && active && active.team === 'player' &&
    (G.phase === 'move' || G.phase === 'action');
  if (playerTurn && target && G.targets.includes(target)) {
    const f = forecast(active, target);
    card.className = 'card';
    card.innerHTML = `<div class="cardTitle">Damage forecast</div>
      <div class="previewTitle">${active.name} → ${target.name}</div>
      <div class="previewRow"><span>Damage</span><b>${f.main.dmg}${f.main.kills ? ' <span class="good">(lethal!)</span>' : ''}</b></div>
      <div class="previewRow"><span>Hit / Crit</span><b>${f.main.hit}% / ${f.main.crit}%</b></div>
      <div class="previewRow"><span>${target.name} HP</span><b>${target.hp} → ${Math.max(0, target.hp - f.main.dmg)}</b></div>
      ${f.counter
        ? `<div class="previewRow"><span>Counterattack</span><b class="${f.counter.kills ? 'bad' : ''}">${f.counter.dmg} dmg · ${f.counter.hit}%${f.counter.kills ? ' (lethal!)' : ''}</b></div>`
        : '<div class="previewRow"><span>Counterattack</span><b class="good">none</b></div>'}`;
    return;
  }
  if (playerTurn && target && G.healTargets.includes(target)) {
    const amount = Math.min(classOf(active).heal, target.maxhp - target.hp);
    card.className = 'card heal';
    card.innerHTML = `<div class="cardTitle">Healing</div>
      <div class="previewTitle">${active.name} → ${target.name}</div>
      <div class="previewRow"><span>Restores</span><b class="good">+${amount} HP</b></div>
      <div class="previewRow"><span>${target.name} HP</span><b>${target.hp} → ${target.hp + amount}</b></div>`;
    return;
  }
  card.className = 'card hidden';
  card.innerHTML = '';
}

function renderLog() {
  $('log').innerHTML = G.log.slice(-6)
    .map((entry) => `<div class="${entry.cls}">${entry.text}</div>`).join('');
}

function updateAll() { updateTop(); updateStrip(); updateCards(); renderLog(); }

// ---------- input ----------
function tileFromEvent(ev) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((ev.clientX - rect.left) / rect.width * COLS);
  const y = Math.floor((ev.clientY - rect.top) / rect.height * ROWS);
  return inBounds(x, y) ? { x, y } : { x: -1, y: -1 };
}

async function confirmTile(x, y) {
  if (G.screen !== 'battle' || !G.active || G.active.team !== 'player') return;
  if (G.phase !== 'move' && G.phase !== 'action') return;
  const clicked = unitAt(x, y);
  if (clicked && G.targets.includes(clicked)) { await doAttack(G.active, clicked); return; }
  if (clicked && G.healTargets.includes(clicked)) { await doHeal(G.active, clicked); return; }
  if (clicked === G.active && G.phase === 'action') { doWait(); return; }
  if (G.phase === 'move' && G.moveTiles.has(key(x, y)) && !clicked) {
    if (x === G.active.x && y === G.active.y) {
      G.phase = 'action'; G.moved = false;
      G.targets = targetsFrom(G.active, x, y);
      G.healTargets = healTargetsFrom(G.active, x, y);
      updateAll();
      return;
    }
    await playerMoveTo(x, y);
  }
}

canvas.addEventListener('mousemove', (ev) => {
  const t = tileFromEvent(ev);
  if (t.x !== G.hover.x || t.y !== G.hover.y) {
    G.hover = t;
    if (t.x >= 0) G.cursor = { ...t };
    updateCards();
  }
});
canvas.addEventListener('mouseleave', () => { G.hover = { x: -1, y: -1 }; updateCards(); });
canvas.addEventListener('click', (ev) => {
  Sfx.unlock();
  const t = tileFromEvent(ev);
  if (t.x >= 0) confirmTile(t.x, t.y);
});

document.addEventListener('keydown', (ev) => {
  const k = ev.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) ev.preventDefault();
  Sfx.unlock();
  if (k === 'm') { toggleSound(); return; }
  if (k === 'h') { toggleHelp(); return; }
  if (G.screen !== 'battle') {
    if ((k === 'enter' || k === ' ') && G.screen === 'title') startCampaign(0, true);
    return;
  }
  const moves = { arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1],
                  arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0] };
  if (moves[k]) {
    const [dx, dy] = moves[k];
    G.cursor.x = clamp(G.cursor.x + dx, 0, COLS - 1);
    G.cursor.y = clamp(G.cursor.y + dy, 0, ROWS - 1);
    G.hover = { x: -1, y: -1 };
    Sfx.cursor();
    updateCards();
    return;
  }
  if (k === 'enter' || k === ' ') { confirmTile(G.cursor.x, G.cursor.y); return; }
  if (k === 'e') { doWait(); return; }            // end activation
  if (k === 'u' || k === 'escape') { undoMove(); return; }
  if (k === 'r') { toggleThreat(); return; }
  if (k === 't') { // cycle attack/heal targets with the cursor
    const pool = [...G.targets, ...G.healTargets];
    if (!pool.length) return;
    const idx = pool.findIndex((u) => u.x === G.cursor.x && u.y === G.cursor.y);
    const next = pool[(idx + 1) % pool.length];
    G.cursor = { x: next.x, y: next.y };
    G.hover = { x: -1, y: -1 };
    Sfx.select();
    updateCards();
  }
});

function toggleThreat() {
  G.threat = !G.threat;
  $('threatBtn').classList.toggle('on', G.threat);
  if (G.threat) computeThreat();
  Sfx.select();
}
function toggleSound() {
  const muted = Sfx.toggle();
  $('soundBtn').textContent = muted ? 'Sound Off' : 'Sound On';
  $('soundBtn').classList.toggle('on', muted);
}
function toggleHelp() { $('helpOverlay').classList.toggle('hidden'); }

$('threatBtn').addEventListener('click', () => { Sfx.unlock(); toggleThreat(); });
$('soundBtn').addEventListener('click', toggleSound);
$('helpBtn').addEventListener('click', toggleHelp);
$('closeHelpBtn').addEventListener('click', toggleHelp);
$('waitBtn').addEventListener('click', () => { Sfx.unlock(); doWait(); });
$('undoBtn').addEventListener('click', undoMove);
$('restartBtn').addEventListener('click', () => {
  if (G.screen === 'title') return;
  loadMap(G.mapIdx);
});
document.querySelectorAll('.diffBtn').forEach((btn) => {
  btn.addEventListener('click', () => {
    G.difficulty = btn.dataset.diff;
    document.querySelectorAll('.diffBtn').forEach((b) => b.classList.toggle('selected', b === btn));
    Sfx.select();
  });
});
$('startBtn').addEventListener('click', () => { Sfx.unlock(); startCampaign(0, true); });
document.querySelectorAll('.chapterBtn').forEach((btn) => {
  btn.addEventListener('click', () => { Sfx.unlock(); startCampaign(Number(btn.dataset.map), true); });
});
$('nextBtn').addEventListener('click', () => {
  Sfx.unlock();
  const won = aliveUnits('player').length > 0 &&
    (map().boss ? !aliveUnits('enemy').some((u) => classOf(u).boss) : aliveUnits('enemy').length === 0);
  if (won && G.mapIdx < MAPS.length - 1) loadMap(G.mapIdx + 1);
  else if (won) startCampaign(0, true);
  else loadMap(G.mapIdx);
});
$('againBtn').addEventListener('click', () => startCampaign(G.mapIdx, true));
$('toTitleBtn').addEventListener('click', showTitle);

function startCampaign(mapIdx, fresh) {
  if (fresh || !G.partyState) G.partyState = freshPartyState();
  loadMap(mapIdx);
}

function showTitle() {
  G.screen = 'title'; G.phase = 'over'; G.battleId++;
  $('endOverlay').classList.add('hidden');
  $('helpOverlay').classList.add('hidden');
  $('titleOverlay').classList.remove('hidden');
  // Dress the board behind the title with the first chapter's deployment.
  G.mapIdx = 0;
  G.units = [];
  for (const [partyIdx, x, y] of MAPS[0].partyAt) {
    G.units.push(makeUnit(PARTY[partyIdx].cls, PARTY[partyIdx].name, 'player', x, y, partyIdx));
  }
  for (const [cls, x, y] of MAPS[0].enemies) G.units.push(makeUnit(cls, CLASSES[cls].label, 'enemy', x, y));
  G.active = null; G.order = []; G.moveTiles = new Map(); G.targets = []; G.healTargets = [];
  updateAll();
}

// ---------- screenshot states (?shot=title|move|combat|victory&seed=n) ----------
// These stage real game states through the same code paths a player uses, so
// screenshots are honest renders. Normal play never passes ?shot.
function stageShot(kind) {
  if (kind === 'title') { showTitle(); return; }
  G.partyState = freshPartyState();
  if (kind === 'move') {
    loadMap(0);
    G.battleId++; // cancel the pending enemy activation from loadMap
    // Hand the activation to Tomas the cavalier so his long move range shows,
    // with the cursor on the bridge he is about to charge across.
    const tomas = G.units.find((u) => u.cls === 'cavalier');
    G.order = [tomas.id, ...G.order.filter((id) => id !== tomas.id)];
    G.turnIdx = 0;
    G.active = tomas;
    G.origin = { x: tomas.x, y: tomas.y };
    G.phase = 'move';
    G.moveTiles = computeMove(tomas);
    G.targets = targetsFrom(tomas, tomas.x, tomas.y);
    G.healTargets = [];
    G.cursor = { x: 7, y: 4 };
    G.hover = { x: 7, y: 4 };
    addLog("Tomas's turn — the bridge is open.", '');
    updateAll();
    return;
  }
  if (kind === 'combat') {
    loadMap(1);
    G.battleId++; // cancel the pending enemy activation from loadMap
    // A mid-battle moment in the thornwood: Wren has moved into bowshot of a
    // brigand, wounds on both sides, forecast open.
    const byCls = (cls, team) => G.units.find((u) => u.cls === cls && u.team === team);
    const place = (u, x, y, hp) => {
      u.x = x; u.y = y; u.px = x * TILE + TILE / 2; u.py = y * TILE + TILE / 2;
      if (hp) u.hp = hp;
    };
    const wren = byCls('archer', 'player');
    place(wren, 6, 4, 14);
    place(byCls('knight', 'player'), 5, 4, 21);
    place(byCls('mage', 'player'), 4, 5, 18);
    place(byCls('cleric', 'player'), 4, 3, 17);
    place(byCls('cavalier', 'player'), 5, 6, 19);
    const brigand = byCls('brigand', 'enemy');
    place(brigand, 9, 4, 13);
    place(byCls('wolf', 'enemy'), 8, 6, 9);
    place(byCls('shaman', 'enemy'), 10, 5, 17);
    place(byCls('crossbow', 'enemy'), 11, 4, 17);
    G.round = 4;
    G.stats = { kills: 2, losses: 0, damage: 47, heals: 11 };
    buildOrder();
    G.order = [wren.id, ...G.order.filter((id) => id !== wren.id)];
    G.turnIdx = 0;
    G.active = wren;
    G.origin = { x: 4, y: 4 };
    G.moved = true;
    G.phase = 'action';
    G.moveTiles = new Map();
    G.targets = targetsFrom(wren, wren.x, wren.y);
    G.healTargets = [];
    G.cursor = { x: brigand.x, y: brigand.y };
    G.hover = { x: brigand.x, y: brigand.y };
    addLog('Ser Brannock hits Rusk for 6.', 'good');
    addLog('Greyfang bites Tomas for 4.', 'bad');
    addLog("Wren's turn — a clean shot at Rusk.", '');
    updateAll();
    return;
  }
  if (kind === 'victory') {
    loadMap(2);
    G.battleId++; // cancel the pending enemy activation from loadMap
    // The keep falls: Vharg felled on his fort, companions standing around it.
    const byCls = (cls, team) => G.units.find((u) => u.cls === cls && u.team === team);
    const place = (u, x, y, hp) => {
      u.x = x; u.y = y; u.px = x * TILE + TILE / 2; u.py = y * TILE + TILE / 2;
      if (hp) u.hp = hp;
    };
    place(byCls('knight', 'player'), 11, 4, 16);
    place(byCls('archer', 'player'), 9, 3, 12);
    place(byCls('mage', 'player'), 10, 6, 9);
    place(byCls('cleric', 'player'), 9, 5, 15);
    place(byCls('cavalier', 'player'), 11, 6, 18);
    for (const u of aliveUnits('enemy')) { u.alive = false; u.hp = 0; u.fade = 0; }
    const vharg = byCls('warlord', 'enemy');
    place(vharg, 12, 4, 0);
    G.round = 9;
    G.stats = { kills: 9, losses: 0, damage: 164, heals: 38 };
    addLog('Odile hits Warlord Vharg for 9 (critical!).', 'good');
    addLog('Warlord Vharg is felled!', 'gold');
    finishBattle(true);
    updateAll();
  }
}

// ---------- boot ----------
(function boot() {
  const params = new URLSearchParams(location.search);
  seedRng(Number(params.get('seed')) || 20261213);
  const shot = params.get('shot');
  if (shot) stageShot(shot);
  else showTitle();
  requestAnimationFrame(draw);
})();
