// SPDX-License-Identifier: MIT
// A sine through Android's audio stack (AAudio, then AudioFlinger and the
// primary HAL), for the page's sound test.
//   tone [seconds, default 3] [hz, default 440]
#include <aaudio/AAudio.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#define RATE 44100
#define FRAMES 441

int main(int argc, char **argv) {
	double seconds = argc > 1 ? atof(argv[1]) : 3;
	double hz = argc > 2 ? atof(argv[2]) : 440;
	AAudioStreamBuilder *b;
	AAudioStream *s;
	aaudio_result_t r = AAudio_createStreamBuilder(&b);
	if (r != AAUDIO_OK) return fprintf(stderr, "builder: %s\n", AAudio_convertResultToText(r)), 1;
	AAudioStreamBuilder_setFormat(b, AAUDIO_FORMAT_PCM_I16);
	AAudioStreamBuilder_setChannelCount(b, 2);
	AAudioStreamBuilder_setSampleRate(b, RATE);
	AAudioStreamBuilder_setUsage(b, AAUDIO_USAGE_MEDIA);
	r = AAudioStreamBuilder_openStream(b, &s);
	AAudioStreamBuilder_delete(b);
	if (r != AAUDIO_OK) return fprintf(stderr, "open: %s\n", AAudio_convertResultToText(r)), 1;
	r = AAudioStream_requestStart(s);
	if (r != AAUDIO_OK) return fprintf(stderr, "start: %s\n", AAudio_convertResultToText(r)), 1;
	int rate = AAudioStream_getSampleRate(s);
	int16_t buf[FRAMES * 2];
	long total = (long)(seconds * rate), done = 0;
	while (done < total) {
		int frames = total - done < FRAMES ? (int)(total - done) : FRAMES;
		for (int i = 0; i < frames; i++) {
			int16_t v = (int16_t)(8000 * sin(2 * M_PI * hz * (double)(done + i) / rate));
			buf[2 * i] = buf[2 * i + 1] = v;
		}
		r = AAudioStream_write(s, buf, frames, 1000000000L);
		if (r < 0) return fprintf(stderr, "write: %s\n", AAudio_convertResultToText(r)), 1;
		done += r;
	}
	AAudioStream_requestStop(s);
	AAudioStream_close(s);
	printf("played %ld frames at %d Hz\n", done, rate);
	return 0;
}
