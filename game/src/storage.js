'use strict';
// High score + local top-5 leaderboard with initials. localStorage can throw (private mode,
// file:// quirks), so every access is guarded and the game keeps working in memory.
const Storage = (() => {
  const KEY = 'neondrift.highscore', BOARD = 'neondrift.board.v1';
  const DEFAULTS = [['NEO', 150000], ['DRF', 120000], ['APX', 90000], ['KRB', 60000], ['LIN', 30000]];
  let memo = 0, board = null;

  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function write(key, v) { try { localStorage.setItem(key, v); } catch (e) { /* storage unavailable */ } }

  function getBoard() {
    if (!board) {
      board = DEFAULTS.map(([n, s]) => ({ n, s }));
      try {
        const saved = JSON.parse(read(BOARD) || 'null');
        if (Array.isArray(saved) && saved.length) board = saved.filter((e) => e && typeof e.n === 'string' && isFinite(e.s)).slice(0, 5);
      } catch (e) { /* corrupt entry: keep defaults */ }
    }
    return board;
  }

  function load() {
    memo = Math.max(memo, parseInt(read(KEY) || '0', 10) || 0, getBoard()[0] ? getBoard()[0].s : 0);
    return memo;
  }

  function save(score) {
    if (score <= memo) return false;
    memo = score;
    write(KEY, String(score));
    return true;
  }

  function qualifies(score) { const b = getBoard(); return score > 0 && (b.length < 5 || score > b[b.length - 1].s); }

  // Insert an entry; returns its rank (0-based) or -1.
  function addEntry(name, score) {
    const b = getBoard();
    b.push({ n: name.slice(0, 3).toUpperCase(), s: score });
    b.sort((a, c) => c.s - a.s);
    board = b.slice(0, 5);
    write(BOARD, JSON.stringify(board));
    return board.findIndex((e) => e.s === score && e.n === name.slice(0, 3).toUpperCase());
  }

  return { load, save, board: getBoard, qualifies, addEntry, DEFAULTS };
})();
