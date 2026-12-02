/* =====================================================================
   Module: Hearth sounds (6.7.0)
   Which sound plays when - the sound engine itself is sounds.js.
   Switch off on this device:  Momentum.modules.enable('sounds', false)
   ===================================================================== */
Momentum.module({
  id: 'sounds',
  name: 'Hearth sounds',
  setup(app) {
    const S = (f, ...a) => { try { window.ProgressionSound && ProgressionSound[f](...a); } catch (e) {} };

    app.on('task:check', ({ count, goal, bonus, bad }) => {
      if (bad) return count >= goal ? S('bad') : S('check', count, goal + 1);   // +1: steps toward a bad treat never reach the happy finale
      return bonus ? S('bonus') : S('check', count, goal);
    });
    app.on('task:replay', ({ task }) => task.type === 'bad' ? S('bad') : S('check', task.max_per_day, task.max_per_day));
    app.on('ach:click',   () => S('check', 1, 1));
    app.on('task:undo',   () => S('undo'));
    app.on('task:reset',  () => S('undo'));
    app.on('day:checkin', () => S('checkin'));
  }
});
