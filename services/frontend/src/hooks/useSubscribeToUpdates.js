import { useEffect, useRef, useState } from 'react'
import useWebSocket, { ReadyState } from 'react-use-websocket'

// Subscribes to a `ui-updates/<topic>` stream on the gateway websocket.
//
// The connection can drop (idle timeout at the proxy, an ICC restart, a
// laptop waking up). It reconnects with a growing delay and subscribes again
// every time it opens: a subscription only lives as long as its socket.
// `reconnections` counts the reopenings, so a caller can reload what it may
// have missed while disconnected.
// An explicit ws(s) URL: not every browser accepts http(s) in a WebSocket URL.
export function updatesUrl (base = import.meta.env.VITE_SERVER_URL) {
  return `${String(base).replace(/^http/, 'ws')}/api/updates/icc`
}

export default function useSubscribeToUpdates (topic) {
  const fullTopic = topic.startsWith('ui-updates/') ? topic : `ui-updates/${topic}`
  const { sendMessage, lastMessage, readyState } = useWebSocket(updatesUrl(), {
    shouldReconnect: () => true,
    retryOnError: true,
    reconnectAttempts: Number.MAX_SAFE_INTEGER,
    // 1s, 2s, 4s ... capped at 15s.
    reconnectInterval: (attempt) => Math.min(1000 * 2 ** attempt, 15000)
  })
  const [reconnections, setReconnections] = useState(0)
  const opened = useRef(false)

  useEffect(() => {
    if (readyState !== ReadyState.OPEN) return
    sendMessage(JSON.stringify({ command: 'subscribe', topic: fullTopic }))
    console.log(`[updates] subscribed to ${fullTopic}${opened.current ? ' (reconnected)' : ''}`)
    if (opened.current) {
      setReconnections((count) => count + 1)
    }
    opened.current = true
  }, [readyState])

  useEffect(() => {
    return () => {
      sendMessage(JSON.stringify({ command: 'unsubscribe', topic: fullTopic }))
    }
  }, [])

  return { readyState, lastMessage, reconnections }
}
