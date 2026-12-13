// Bannerfall Tactics — static game data: terrain, unit classes and the three chapters.
// Everything here is original to this game; the engine in game.js interprets it.

'use strict';

// Terrain keyed by the single character used in the map rows below.
//   cost   movement points to enter (Infinity = impassable)
//   def    defence bonus for a unit standing here
//   dodge  hit-chance penalty for attackers shooting at a unit here
//   heal   HP restored at the start of a round
const TERRAIN = {
  '.': { name: 'Plains',   cost: 1,        def: 0, dodge: 0,  heal: 0 },
  '=': { name: 'Road',     cost: 1,        def: 0, dodge: 0,  heal: 0 },
  'b': { name: 'Bridge',   cost: 1,        def: 0, dodge: 0,  heal: 0 },
  'F': { name: 'Forest',   cost: 2,        def: 2, dodge: 15, heal: 0 },
  'M': { name: 'Mountain', cost: 3,        def: 3, dodge: 20, heal: 0 },
  '~': { name: 'River',    cost: Infinity, def: 0, dodge: 0,  heal: 0 },
  '+': { name: 'Fort',     cost: 2,        def: 3, dodge: 20, heal: 4 },
  'V': { name: 'Village',  cost: 1,        def: 2, dodge: 10, heal: 3 },
};

// Unit classes. range is [min, max] in Manhattan tiles. magic attacks test
// Resistance instead of Defence. heal is the cleric's restoration amount.
// growth is the stat gain on level-up. color paints the unit's cloak/banner.
const CLASSES = {
  knight:   { label: 'Knight',   glyph: '♞', hp: 29, atk: 10,  def: 6, res: 2, spd: 5, mov: 4, range: [1, 1], weapon: 'Oathblade',     color: '#3f6fb5', growth: { hp: 3, atk: 1, def: 1, res: 0, spd: 0 } },
  archer:   { label: 'Archer',   glyph: '➶', hp: 20, atk: 9,  def: 3, res: 3, spd: 7, mov: 5, range: [2, 3], weapon: 'Yew Longbow',   color: '#4d8f4a', growth: { hp: 2, atk: 1, def: 0, res: 0, spd: 1 } },
  mage:     { label: 'Mage',     glyph: '✦', hp: 20, atk: 12, def: 2, res: 6, spd: 6, mov: 4, range: [1, 2], weapon: 'Ember Tome',    color: '#8a4fb5', magic: true, growth: { hp: 2, atk: 2, def: 0, res: 1, spd: 0 } },
  cleric:   { label: 'Cleric',   glyph: '✚', hp: 22, atk: 5,  def: 3, res: 7, spd: 6, mov: 4, range: [1, 2], weapon: 'Dawn Mace',     color: '#d9c9a3', heal: 13, growth: { hp: 2, atk: 0, def: 0, res: 1, spd: 1 } },
  cavalier: { label: 'Cavalier', glyph: '♟', hp: 26, atk: 10,  def: 4, res: 2, spd: 8, mov: 7, range: [1, 1], weapon: 'Vale Lance',    color: '#c98a2d', mounted: true, growth: { hp: 3, atk: 1, def: 0, res: 0, spd: 1 } },

  brigand:  { label: 'Brigand',  glyph: '⚔', hp: 21, atk: 8,  def: 3, res: 1, spd: 6, mov: 5, range: [1, 1], weapon: 'Notched Axe',   color: '#a03a2c' },
  crossbow: { label: 'Crossbow', glyph: '➹', hp: 17, atk: 7,  def: 3, res: 2, spd: 5, mov: 4, range: [2, 3], weapon: 'Ash Crossbow',  color: '#8a5a34' },
  shaman:   { label: 'Shaman',   glyph: '☾', hp: 17, atk: 9, def: 2, res: 5, spd: 5, mov: 4, range: [1, 2], weapon: 'Hex Fetish',    color: '#5a3d7a', magic: true },
  wolf:     { label: 'Dire Wolf',glyph: '♜', hp: 16, atk: 8,  def: 2, res: 1, spd: 9, mov: 6, range: [1, 1], weapon: 'Fangs',         color: '#6b6f78', beast: true },
  brute:    { label: 'Brute',    glyph: '♜', hp: 32, atk: 11, def: 5, res: 1, spd: 3, mov: 4, range: [1, 1], weapon: 'War Maul',      color: '#7a2e22' },
  warlord:  { label: 'Warlord',  glyph: '♛', hp: 40, atk: 12, def: 7, res: 4, spd: 6, mov: 4, range: [1, 2], weapon: 'Ashen Brand',   color: '#33272e', boss: true },
};

// The five companions. They keep levels and XP between chapters.
const PARTY = [
  { cls: 'knight',   name: 'Ser Brannock' },
  { cls: 'archer',   name: 'Wren' },
  { cls: 'mage',     name: 'Odile' },
  { cls: 'cleric',   name: 'Sister Maud' },
  { cls: 'cavalier', name: 'Tomas' },
];

// Three chapters, each 14 x 10. partyAt/enemies are [classOrPartyIndex, x, y]
// (enemies may carry a 4th element: aggro radius — they hold position until a
// hero comes that close or they are wounded; absent means always hunting).
const MAPS = [
  {
    title: 'Chapter I', name: 'Ember Ford',
    objective: 'Rout the raiders holding the ford',
    intro: 'Raiders hold the only bridge over the Ember. Cross it, and clear the far bank.',
    rows: [
      '..F....~~..F...',
      '....F..~~...F..',
      '.V.....~~.F....',
      '.....F.~~....+.',
      '=======bb======',
      '..F....~~..F...',
      '....M..~~......',
      '.F.....~~.M.F..',
      '......F~~......',
      '..F....~~..V...',
    ],
    partyAt: [[0, 1, 4], [1, 0, 3], [2, 0, 5], [3, 1, 6], [4, 2, 4]],
    enemies: [
      ['brigand', 9, 4], ['brigand', 10, 3], ['crossbow', 11, 5],
      ['wolf', 10, 6], ['brigand', 12, 4, 6], ['shaman', 12, 3, 6],
      ['crossbow', 12, 6, 6], ['brute', 11, 4, 5],
    ],
  },
  {
    title: 'Chapter II', name: 'Thornwood Ambush',
    objective: 'Survive the ambush — rout every attacker',
    intro: 'The thornwood road is a trap: wolves in the trees, hexes in the dark. Hold together.',
    rows: [
      'F..F....F...F.',
      '..F..M....F....',
      '.F.....F....V..',
      '...FF.....FF...',
      '=====F==F=====',
      '.F....FF....F..',
      '....F......M...',
      '..M...F..F.....',
      '.V...F....F..F.',
      'F....F..F....F.',
    ],
    partyAt: [[0, 2, 4], [1, 1, 3], [2, 1, 5], [3, 0, 4], [4, 3, 4]],
    enemies: [
      ['wolf', 6, 2], ['wolf', 7, 7], ['brigand', 9, 4], ['brigand', 10, 3],
      ['shaman', 11, 5], ['crossbow', 12, 4], ['wolf', 12, 7, 7],
      ['brigand', 12, 2, 7], ['shaman', 13, 5, 7], ['brute', 11, 4, 6],
    ],
  },
  {
    title: 'Chapter III', name: 'The Ashen Keep',
    objective: 'Defeat Warlord Vharg on his fort',
    intro: 'Vharg waits behind stone and steel. Break his guard, then bring the black banner down.',
    rows: [
      'M...F....F...M',
      '..F.....F.....',
      '.V...FF....F..',
      '....F....M....',
      '=======....+..',
      '..F.......F...',
      '.M....FF......',
      '.....F....V...',
      '..F......F....',
      'M....F......M.',
    ],
    partyAt: [[0, 1, 4], [1, 0, 3], [2, 0, 5], [3, 1, 6], [4, 2, 4]],
    enemies: [
      ['brigand', 7, 4], ['wolf', 8, 6], ['crossbow', 9, 3], ['shaman', 9, 5],
      ['brute', 10, 4, 7], ['brigand', 10, 6, 7], ['crossbow', 12, 2, 7],
      ['shaman', 12, 7, 7], ['warlord', 12, 4, 5],
    ],
    boss: true,
  },
];

const ENEMY_NAMES = {
  brigand: ['Rusk', 'Hobb', 'Fenna', 'Garrick', 'Moss'],
  crossbow: ['Pell', 'Sada', 'Ostran'],
  shaman: ['Mother Vex', 'Ilya', 'The Hollow'],
  wolf: ['Greyfang', 'Snarl', 'Murk'],
  brute: ['Bould', 'Karg'],
  warlord: ['Warlord Vharg'],
};
