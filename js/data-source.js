/* 数据源只穿过对象，数组中的记录属于该表，不再递归猜测主表。 */
(function (root) {
  'use strict';
  const JT = root.JT ||= {};
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const label = path => '$' + path.map(k => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(k) ? '.' + k : '[' + JSON.stringify(k) + ']').join('');
  const names = new Set(['data', 'list', 'records', 'rows', 'result', 'items', 'content']);
  const preferred = ['data', 'data.list', 'data.records', 'result.rows', 'list'];

  function discover(value) {
    const sources = [{ value, path: [], label: '$' }], candidates = [];
    function walk(obj, prefix) {
      for (const key of Object.keys(obj)) {
        const child = obj[key], path = prefix.concat(key);
        if (object(child)) {
          const before = sources.length;
          walk(child, path);
          if (sources.length > before) sources.splice(before, 0, { value: child, path, label: label(path) });
        } else if (Array.isArray(child)) {
          const source = { value: child, path, label: label(path) };
          sources.push(source);
          const known = names.has(key.toLowerCase());
          if (!known && (!child.length || !child.every(object))) continue;
          const rank = preferred.indexOf(path.join('.').toLowerCase());
          source.rank = (rank >= 0 ? rank : known ? 5 : 6) + (child.length ? 0 : 10);
          candidates.push(source);
        }
      }
    }
    if (object(value)) walk(value, []);
    candidates.sort((a, b) => a.rank - b.rank);
    const ambiguous = candidates.length > 1 && candidates[0].rank === candidates[1].rank;
    return { sources, ambiguous, selected: !candidates.length || ambiguous ? 0 : sources.indexOf(candidates[0]) };
  }

  function outer(value, path) {
    const entries = [];
    for (let i = 0; i < path.length; i++) {
      for (const [k, v] of Object.entries(value)) {
        if (k !== path[i] && (v === null || typeof v !== 'object')) entries.push([label(path.slice(0, i).concat(k)), v]);
      }
      value = value[path[i]];
    }
    return entries;
  }

  // 先用原生解析校验输入。仅在可能损失精度时扫描数字字面量，跳过字符串内容。
  function parse(text) {
    const parsed = JSON.parse(text);
    if (!/\d{16}|\d[eE][+-]?\d|[\d.]{17}/.test(text)) return parsed;
    let changed = false;
    const safe = text.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token => {
      if (token[0] === '"') return token;
      const value = Number(token);
      const digits = token.split(/[eE]/)[0].replace(/[-.]/g, '').replace(/^0+/, '');
      if (digits.length <= 15 && Number.isFinite(value) && Math.abs(value) < 1e15 && (value || !digits)) return token;
      changed = true;
      return '"' + token + '"';
    });
    return changed ? JSON.parse(safe) : parsed;
  }
  JT.dataSource = { discover, outer, parse, label };
  if (typeof module !== 'undefined') module.exports = JT.dataSource;
})(typeof window === 'undefined' ? globalThis : window);
