/* 一次展开一条数组路径。保留原记录和明细下标，便于定位和切换视图。 */
(function (root) {
  'use strict';
  const JT = root.JT ||= {};
  function replaceAt(row, path, value, depth = 0) {
    const key = path[depth], copy = { ...row };
    if (depth + 1 < path.length) value = replaceAt(row?.[key], path, value, depth + 1);
    if (value === undefined) delete copy[key];
    else Object.defineProperty(copy, key, { value, enumerable: true, writable: true, configurable: true });
    return copy;
  }
  function expand(base, field, keepEmpty, keepParent = true) {
    const parent = [], child = [];
    for (let i = 0; i < base.length; i++) {
      const items = field.get(base[i]);
      if (Array.isArray(items) && items.length) {
        for (let j = 0; j < items.length; j++) {
          parent.push(i); child.push(j);
        }
      } else if (keepEmpty || items != null && !Array.isArray(items)) {
        parent.push(i); child.push(-1);
      }
    }
    const at = index => {
      const row = base[parent[index]], items = field.get(row);
      if (child[index] === -1 && keepParent && !Array.isArray(items)) return row;
      const value = Array.isArray(items) ? items[child[index]] : items;
      return replaceAt(keepParent ? row : undefined, field.path, value);
    };
    // 大表按行即时组装，连续读取一行的多列时只组装一次。
    let lastIndex = -1, lastRow;
    const rows = parent.length <= 10000 ? parent.map((_, i) => at(i)) :
      new Proxy(new Array(parent.length), {
        get(target, key, receiver) {
          if (typeof key !== 'string' || !Object.hasOwn(parent, key) || key === 'length') {
            return Reflect.get(target, key, receiver);
          }
          if (lastIndex !== key) { lastIndex = key; lastRow = at(+key); }
          return lastRow;
        },
        has(target, key) { return key in parent || key in target; },
      });
    return { rows, parent, child, path: field.path };
  }
  function origin(expansion, index, path) {
    if (!expansion) return { index, path };
    const { parent, child, path: prefix } = expansion;
    if (child[index] >= 0 && prefix.every((k, i) => path[i] === k)) {
      path = [...prefix, child[index], ...path.slice(prefix.length)];
    }
    return { index: parent[index], path };
  }
  JT.flatten = { expand, origin };
  if (typeof module !== 'undefined') module.exports = JT.flatten;
})(typeof window === 'undefined' ? globalThis : window);
