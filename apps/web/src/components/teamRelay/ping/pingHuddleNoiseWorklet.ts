import { HuddleNoiseReducer } from "./pingHuddleNoiseCore";

// Web Audio worklet globals are not included in the DOM TypeScript lib.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  process(
    inputs: ReadonlyArray<ReadonlyArray<Float32Array>>,
    outputs: ReadonlyArray<ReadonlyArray<Float32Array>>,
  ): boolean;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class HuddleNoiseReducerProcessor extends AudioWorkletProcessor {
  private readonly reducer = new HuddleNoiseReducer({ sampleRate });

  override process(
    inputs: ReadonlyArray<ReadonlyArray<Float32Array>>,
    outputs: ReadonlyArray<ReadonlyArray<Float32Array>>,
  ): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return true;
    if (!input) {
      output.fill(0);
      return true;
    }
    this.reducer.processBlock(input, output);
    return true;
  }
}

registerProcessor("t3-huddle-noise-reducer", HuddleNoiseReducerProcessor);
