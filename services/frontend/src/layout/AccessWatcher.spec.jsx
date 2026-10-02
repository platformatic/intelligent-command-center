import { expect, test, vi } from 'vitest'
import AccessWatcher from './AccessWatcher'

const state = vi.hoisted(() => ({
  version: 0,
  revalidatorState: 'idle',
  lastVersion: { current: 0 },
  effects: [],
  revalidations: 0
}))

vi.mock('react', () => ({
  useEffect: (effect, dependencies) => { state.effects.push({ effect, dependencies }) },
  useRef: () => state.lastVersion
}))
vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/' }),
  useRevalidator: () => ({
    state: state.revalidatorState,
    revalidate: () => { state.revalidations++ }
  })
}))
vi.mock('~/useICCStore', () => ({
  default: (selector) => selector({
    accessVersion: state.version,
    refreshAccess: () => {},
    notifyAccessChanged: () => {}
  })
}))
vi.mock('~/hooks/useSubscribeToUpdates', () => ({
  default: () => ({ lastMessage: null, reconnections: 0 })
}))

test('revalidates a permission change after a busy route becomes idle', () => {
  let previousDependencies
  function render () {
    state.effects = []
    AccessWatcher()
    const { effect, dependencies } = state.effects.at(-1)
    if (!previousDependencies || dependencies.some((value, index) => value !== previousDependencies[index])) {
      effect()
    }
    previousDependencies = dependencies
  }

  render()
  state.version = 1
  state.revalidatorState = 'loading'
  render()
  expect(state.revalidations).toBe(0)

  state.revalidatorState = 'idle'
  render()
  expect(state.revalidations).toBe(1)
  render()
  expect(state.revalidations).toBe(1)
})
