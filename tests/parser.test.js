import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseRecommendations } from '../src/parser.js';

const FILE_PATH = path.resolve('underrated_recommendations.txt');

describe('parseRecommendations', () => {
  it('parses all 750 entries with complete metadata', () => {
    const { items, parts, subcategories } = parseRecommendations(FILE_PATH);
    assert.equal(items.length, 750);
    assert.equal(parts.length, 15);
    assert.equal(subcategories.length, 51);

    for (const item of items) {
      assert.ok(item.id, 'id missing');
      assert.ok(item.title, `title missing for ${item.id}`);
      assert.ok(item.year, `year missing for ${item.id}`);
      assert.ok(item.language, `language missing for ${item.id}`);
      assert.ok(item.synopsis, `synopsis missing for ${item.id}`);
      assert.ok(['underrated', 'essential'].includes(item.tier));
      assert.ok(['movie', 'tv', 'anime_series', 'anime_movie', 'other'].includes(item.type));
    }
  });

  it('handles nested parentheses and YYYY-present year spans', () => {
    const { items } = parseRecommendations(FILE_PATH);
    const dungeon = items.find((i) => i.id === '443');
    assert.ok(dungeon);
    assert.equal(dungeon.title, 'Delicious in Dungeon (Dungeon Meshi)');
    assert.equal(dungeon.year, '2024-present');
    assert.equal(dungeon.language, 'Japanese (English Subtitles / Dub)');
    assert.equal(dungeon.tier, 'essential');
    assert.equal(dungeon.type, 'anime_series');
  });

  it('assigns tiers and types accurately across all 15 parts', () => {
    const { items } = parseRecommendations(FILE_PATH);
    assert.equal(items.find((i) => i.id === '001').type, 'movie');
    assert.equal(items.find((i) => i.id === '001').tier, 'underrated');
    assert.equal(items.find((i) => i.id === '111').type, 'tv');
    assert.equal(items.find((i) => i.id === '186').type, 'anime_series');
    assert.equal(items.find((i) => i.id === '241').type, 'anime_movie');
    assert.equal(items.find((i) => i.id === '271').type, 'other');
    assert.equal(items.find((i) => i.id === '301').tier, 'essential');
    assert.equal(items.find((i) => i.id === '476').type, 'anime_movie');
    assert.equal(items.find((i) => i.id === '501').type, 'movie');
    assert.equal(items.find((i) => i.id === '551').type, 'tv');
    assert.equal(items.find((i) => i.id === '711').type, 'anime_series');
    assert.equal(items.find((i) => i.id === '736').type, 'anime_movie');
  });
});
