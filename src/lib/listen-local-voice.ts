// Reuse one worker and audio element per reader. Ignore stale results on seek or close.
export class LocalVoice {
  private worker = new Worker('/listen-voice/worker.js');
  private audio = new Audio();
  private id = 0;
  private url = '';
  private section = '';

  speak(text: string, rate: number, ended: () => void, failed: () => void, progress: (seconds: number) => void) {
    const id = ++this.id;
    const live = () => id === this.id;
    const timer = setTimeout(() => { if (live()) failed(); }, 30000);
    const fail = () => { clearTimeout(timer); if (live()) failed(); };
    const play = () => {
      this.audio.playbackRate = rate;
      this.audio.onended = () => { if (live()) ended(); };
      this.audio.ontimeupdate = () => { if (live()) progress(Math.floor(this.audio.currentTime)); };
      this.audio.onerror = fail;
      void this.audio.play().then(() => clearTimeout(timer), fail);
    };
    if (this.url && this.section === text && !this.audio.ended) play();
    else {
      this.worker.onerror = fail;
      this.worker.onmessage = ({data}) => {
        if (!live() || data.id !== id) return;
        if (data.error) return fail();
        if (this.url) URL.revokeObjectURL(this.url);
        this.section = text;
        this.url = URL.createObjectURL(new Blob([data.wave], {type:'audio/wav'}));
        this.audio.src = this.url;
        play();
      };
      this.worker.postMessage({id, text});
    }
    return () => {
      clearTimeout(timer);
      this.id++;
      this.audio.pause();
      this.audio.ontimeupdate = this.audio.onended = this.audio.onerror = null;
    };
  }

  dispose() {
    this.id++;
    this.worker.terminate();
    this.audio.pause();
    if (this.url) URL.revokeObjectURL(this.url);
  }
}
