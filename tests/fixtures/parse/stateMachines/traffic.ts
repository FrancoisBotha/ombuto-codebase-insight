import { createMachine, setup } from 'xstate';

const sharedStates = { idle: {} };
const EVENT_NAME = 'GO';
declare function getTarget(): string;
declare function buildState(): object;
declare const pausedTarget: string;

export const trafficMachine = createMachine({
  id: 'traffic',
  initial: 'green',
  on: { POWER_OUTAGE: '.red.blinking' },
  states: {
    green: {
      on: { TIMER: 'yellow' },
    },
    yellow: {
      on: { TIMER: { target: 'red', actions: 'log' } },
    },
    red: {
      initial: 'walk',
      states: {
        walk: { on: { PED_COUNTDOWN: 'wait' } },
        wait: { on: { PED_COUNTDOWN: 'stop' } },
        stop: { id: 'redStop' },
        blinking: {},
      },
      on: { TIMER: 'green', RESET: '#redStop' },
    },
  },
} as const);

const config = { id: 'fromVariable', initial: 'a', states: { a: {} } };
export const variableMachine = createMachine(config);

export const partialMachine = createMachine({
  id: 'partial',
  initial: 'idle',
  states: {
    ...sharedStates,
    idle: {
      on: {
        [EVENT_NAME]: 'running',
        START: 'running',
        STOP: getTarget(),
        PAUSE: { target: pausedTarget },
      },
    },
    running: buildState(),
    paused: {},
  },
});

export const fetchMachine = setup({ actions: {} }).createMachine({
  id: 'fetch',
  initial: 'idle',
  states: {
    idle: { on: { FETCH: 'loading' } },
    loading: { on: { DONE: 'idle' } },
  },
});
