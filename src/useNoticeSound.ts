import { onBeforeUnmount, ref } from 'vue'
import type { EventNotice } from './eventFeed'

export function useNoticeSound() {
  const status = ref<'idle' | 'ready' | 'blocked' | 'unsupported'>('idle')
  let audio: AudioContext | undefined
  let soundingUntil = 0

  function getAudio() {
    if (audio) return audio
    if (!window.AudioContext) {
      status.value = 'unsupported'
      return undefined
    }
    try {
      audio = new AudioContext()
      return audio
    } catch {
      status.value = 'unsupported'
      return undefined
    }
  }

  async function sound(test: boolean, volume: number): Promise<boolean> {
    if (volume === 0) return true
    if (!test && navigator.userActivation && !navigator.userActivation.hasBeenActive) {
      status.value = 'blocked'
      return false
    }
    const context = getAudio()
    if (!context) return false

    let resumeTimeout: number | undefined
    try {
      if (context.state !== 'running') {
        await Promise.race([
          context.resume(),
          new Promise<void>(resolve => { resumeTimeout = window.setTimeout(resolve, 800) }),
        ])
      }
      if (context.state !== 'running') {
        status.value = 'blocked'
        return false
      }

      const now = context.currentTime
      if (!test && now < soundingUntil) return true

      const oscillator = context.createOscillator()
      const envelope = context.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(680, now)
      oscillator.frequency.setValueAtTime(880, now + 0.12)
      envelope.gain.setValueAtTime(0.001, now)
      envelope.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.055 * volume / 100), now + 0.02)
      envelope.gain.exponentialRampToValueAtTime(0.001, now + 0.11)
      envelope.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.045 * volume / 100), now + 0.14)
      envelope.gain.exponentialRampToValueAtTime(0.001, now + 0.29)
      oscillator.connect(envelope).connect(context.destination)
      oscillator.onended = () => {
        oscillator.disconnect()
        envelope.disconnect()
      }
      oscillator.start(now)
      oscillator.stop(now + 0.3)
      soundingUntil = now + 0.3
      status.value = 'ready'
      return true
    } catch {
      status.value = 'blocked'
      return false
    } finally {
      window.clearTimeout(resumeTimeout)
    }
  }

  function play(notices: readonly EventNotice[], volume = 100) {
    if (notices.some(notice => !notice.preview && (notice.kind === 'alarm' || notice.kind === 'communication-lost'))) {
      void sound(false, volume)
    }
  }

  onBeforeUnmount(() => { void audio?.close().catch(() => undefined) })
  return { status, play, preview: (volume = 100) => sound(true, volume) }
}
