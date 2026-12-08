'use strict';
// High score persistence. localStorage can throw (private mode, file:// quirks), so every
// access is guarded and the game keeps working with an in-memory value.
const Storage = (() => {
  const KEY = 'neondrift.highscore';
  let memo = 0;
  function load() {
    try { memo = Math.max(memo, parseInt(localStorage.getItem(KEY) || '0', 10) || 0); } catch (e) { /* storage unavailable */ }
    return memo;
  }
  function save(score) {
    if (score <= memo) return false;
    memo = score;
    try { localStorage.setItem(KEY, String(score)); } catch (e) { /* storage unavailable */ }
    return true;
  }
  return { load, save };
})();
