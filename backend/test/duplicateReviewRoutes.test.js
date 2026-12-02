const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createServer } = require('node:http');
const supabasePath = require.resolve('../supabaseClient');
require.cache[supabasePath] = { id: supabasePath, filename: supabasePath, loaded: true, exports: {} };
const { createDuplicateReviewRouter } = require('../routes/duplicateReview');

const users = {
  'admin-token': { id: 'admin-user' },
  'member-token': { id: 'member-user' },
  'applicant-token': { id: 'applicant-user' },
};
const profiles = {
  'admin-user': { role: 'admin', member_id: null },
  'member-user': { role: 'member', member_id: 'member-1' },
  'applicant-user': { role: 'applicant', member_id: null },
};
let rpcCall;

const client = {
  auth: {
    getUser: async (token) => users[token]
      ? { data: { user: users[token] }, error: null }
      : { data: { user: null }, error: new Error('Invalid token') },
  },
  rpc: async (name, args) => {
    rpcCall = { name, args };
    return { data: { auditId: 'audit-id', survivorId: args.p_survivor_id, mergedMemberId: 'loser-id', movedRecordCounts: {} }, error: null };
  },
  from(table) {
    const query = { filters: {} };
    const chain = {
      select() { return chain; },
      eq(key, value) { query.filters[key] = value; return chain; },
      order() { return chain; },
      limit() { return Promise.resolve({ data: [], error: null }); },
      maybeSingle() { return Promise.resolve({ data: profiles[query.filters.id] ?? null, error: null }); },
    };
    assert.ok(['profiles', 'duplicate_review_pairs'].includes(table));
    return chain;
  },
};

test('duplicate review endpoints require an admin profile', async (t) => {
  const app = express();
  app.use(express.json());
  app.use(createDuplicateReviewRouter(client));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/`;

  for (const [name, token, expected] of [
    ['anonymous caller', null, 401],
    ['member caller', 'member-token', 403],
    ['applicant caller', 'applicant-token', 403],
    ['admin caller', 'admin-token', 200],
  ]) {
    await t.test(name, async () => {
      const response = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      assert.equal(response.status, expected);
    });
  }

  await t.test('admin can confirm a merge with a chosen survivor and field sources', async () => {
    const response = await fetch(`${url}00000000-0000-4000-8000-000000000401/merge`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ survivorId: '00000000-0000-4000-8000-000000000201', fieldSources: { email: 'b', city: 'a' } }),
    });
    assert.equal(response.status, 200);
    assert.equal(rpcCall.name, 'merge_duplicate_members');
    assert.equal(rpcCall.args.p_admin_id, 'admin-user');
    assert.deepEqual(rpcCall.args.p_field_sources, { email: 'b', city: 'a' });
  });

  await t.test('merge rejects unrecognized field sources before calling the database', async () => {
    rpcCall = undefined;
    const response = await fetch(`${url}00000000-0000-4000-8000-000000000401/merge`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ survivorId: '00000000-0000-4000-8000-000000000201', fieldSources: { role: 'a' } }),
    });
    assert.equal(response.status, 400);
    assert.equal(rpcCall, undefined);
  });
});

test('duplicate scan matches members across pages and bounds its ID filters', async (t) => {
  const members = Array.from({ length: 101 }, (_, index) => ({
    id: `member-${String(index).padStart(3, '0')}`,
    email: index === 0 || index === 100 ? 'same@example.test' : `member${index}@example.test`,
  }));
  const employment = members.map((member, index) => ({
    id: member.id,
    member_id: index === 100 ? members[100].id : members[0].id,
    company: index >= 99 ? 'Shared company' : `Company ${index}`,
  }));
  employment.splice(99, 0, { id: 'member-098-extra', member_id: members[0].id, company: 'Another company' });
  let insertedCandidates = [];
  const scanClient = {
    auth: client.auth,
    from(table) {
      if (table === 'profiles') return client.from(table);
      let selectedColumns = '';
      let afterId = '';
      let memberIds = [];
      const chain = {
        select(columns) {
          selectedColumns = columns;
          return chain;
        },
        is() {
          return chain;
        },
        gt(column, id) {
          assert.equal(column, 'id');
          afterId = id;
          return chain;
        },
        order(column) {
          assert.equal(column, 'id');
          return chain;
        },
        async limit(size) {
          const rows = table === 'members' ? members : employment.filter((row) => memberIds.includes(row.member_id));
          return { data: rows.filter((row) => row.id > afterId).slice(0, size), error: null };
        },
        in(column, ids) {
          assert.equal(column, 'member_id');
          assert.ok(ids.length <= 100);
          memberIds = ids;
          if (table === 'member_profile') {
            if (selectedColumns.split(',').map((column) => column.trim()).includes('job_title')) {
              return Promise.resolve({ data: null, error: new Error('column member_profile.job_title does not exist') });
            }
            return Promise.resolve({
              data: ids.map((id) => ({ member_id: id, company_id: null })),
              error: null,
            });
          }
          if (table === 'employment_history') return chain;
          throw new Error(`Unexpected table queried: ${table}`);
        },
        upsert(candidates, options) {
          assert.equal(options.onConflict, 'member_low_id,member_high_id');
          insertedCandidates = candidates;
          return {
            select: async () => ({
              data: candidates.map((_, index) => ({ id: `pair-${index + 1}` })),
              error: null,
            }),
          };
        },
      };
      return chain;
    },
  };
  const app = express();
  app.use(createDuplicateReviewRouter(scanClient));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/scan`, {
    method: 'POST',
    headers: { Authorization: 'Bearer admin-token' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { scanned: 101, candidates: 1, added: 1 });
  assert.equal(insertedCandidates[0].member_low_id, members[0].id);
  assert.equal(insertedCandidates[0].member_high_id, members[100].id);
  assert.ok(insertedCandidates[0].match_reasons.some((reason) => reason.field === 'company'));
});

test('duplicate scan reports zero matches as a successful scan', async (t) => {
  const member = {
    id: 'member-1',
    first_name: 'Unique',
    last_name: 'Person',
    email: 'unique@example.test',
    linkedin_url: null,
    phone: null,
  };
  const scanClient = {
    auth: client.auth,
    from(table) {
      if (table === 'profiles') return client.from(table);
      let selectedColumns = '';
      let afterId;
      const chain = {
        select(columns) {
          selectedColumns = columns;
          return chain;
        },
        is() {
          return chain;
        },
        gt(column, id) {
          afterId = id;
          return chain;
        },
        order() { return chain; },
        async limit() {
          return { data: table === 'members' && !afterId ? [member] : [], error: null };
        },
        in() {
          if (table === 'member_profile') {
            assert.equal(selectedColumns.includes('job_title'), false);
            return Promise.resolve({ data: [{ member_id: member.id, company_id: null }], error: null });
          }
          if (table === 'employment_history') return chain;
          throw new Error(`Unexpected table queried: ${table}`);
        },
        upsert() {
          assert.fail('A scan with no matches should not write candidate rows');
        },
      };
      return chain;
    },
  };
  const app = express();
  app.use(createDuplicateReviewRouter(scanClient));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/scan`, {
    method: 'POST',
    headers: { Authorization: 'Bearer admin-token' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { scanned: 1, candidates: 0, added: 0 });
});
