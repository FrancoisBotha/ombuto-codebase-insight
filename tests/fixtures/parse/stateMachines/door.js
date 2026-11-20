const { Machine } = require('xstate');

const doorMachine = Machine({
  initial: 'closed',
  states: {
    closed: {
      on: {
        OPEN: [
          { target: 'opened', cond: 'isUnlocked' },
          { target: 'locked' },
        ],
        LOCK: 'locked',
      },
    },
    locked: { on: { UNLOCK: 'closed' } },
    opened: { on: { CLOSE: 'closed', KNOCK: {} } },
  },
});

function notAMachine() {
  return Machine;
}

module.exports = { doorMachine, notAMachine };
