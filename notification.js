let notificationAudioContext;
function prepareNotificationSound() {
  if (!window.AudioContext || notificationAudioContext) return;
  notificationAudioContext = new AudioContext();
  notificationAudioContext.resume().catch((error) => console.warn('Não foi possível preparar o som de conclusão:', error));
}
function playNotificationBubble() {
  if (!notificationAudioContext) return;
  notificationAudioContext.resume().then(() => {
    const now = notificationAudioContext.currentTime;
    const master = notificationAudioContext.createGain();
    master.gain.value = 0.18;
    master.connect(notificationAudioContext.destination);
    for (const [offset, startFrequency, endFrequency, duration, level] of [
      [0, 980, 610, 0.16, 0.42],
      [0.09, 720, 1040, 0.2, 0.24]
    ]) {
      const oscillator = notificationAudioContext.createOscillator();
      const envelope = notificationAudioContext.createGain();
      const start = now + offset;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(startFrequency, start);
      oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
      envelope.gain.setValueAtTime(0.0001, start);
      envelope.gain.exponentialRampToValueAtTime(level, start + 0.018);
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      oscillator.connect(envelope);
      envelope.connect(master);
      oscillator.start(start);
      oscillator.stop(start + duration);
    }
    master.gain.setValueAtTime(0.18, now + 0.3);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
  }).catch((error) => console.warn('Não foi possível tocar o som de conclusão:', error));
}
