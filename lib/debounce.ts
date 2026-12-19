// Runs `callback` once, `delay` seconds after the last call.
export function debounce(callback: () => void, delay: number) {
	let timer: HSTimer | null = null;
	return {
		call() {
			timer?.stop();
			timer = hs.timer.doAfter(delay, () => {
				timer = null;
				callback();
			});
		},
		cancel() {
			timer?.stop();
			timer = null;
		}
	};
}
