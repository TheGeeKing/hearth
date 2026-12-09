import { describe, expect, it } from "vitest";
import { createMemo, createSignal, refresh } from "solid-js";
import { Async } from "./ui";
import { $, mount, settle } from "./test/mount";

/** A fetch the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe("Async", () => {
  it("shows the loading content until the data arrives, then the data", async () => {
    const d = deferred<string>();
    const host = mount(() => {
      const value = createMemo(() => d.promise);
      return (
        <Async loading={<p class="wait">Loading…</p>}>
          <p class="done">{value()}</p>
        </Async>
      );
    });
    await settle();
    expect($(host, ".wait")).not.toBeNull();
    expect($(host, ".done")).toBeNull();
    d.resolve("hello");
    await settle();
    expect($(host, ".wait")).toBeNull();
    expect($(host, ".done")!.textContent).toBe("hello");
  });

  it("says what could not be loaded, and why", async () => {
    const host = mount(() => {
      const value = createMemo(async () => {
        throw new Error("server said no");
      });
      return (
        <Async failed="Could not load the rules">
          <p class="done">{String(value())}</p>
        </Async>
      );
    });
    await settle();
    expect($(host, ".done")).toBeNull();
    expect($(host, ".error")!.textContent).toBe("Could not load the rules: Error: server said no");
  });

  it("keeps what is shown while the same question is asked again", async () => {
    let answer = "first";
    let release: (() => void) | undefined;
    let reload!: () => void;
    const host = mount(() => {
      const value = createMemo(
        () =>
          new Promise<string>((resolve) => {
            const give = () => resolve(answer);
            if (answer === "first") give();
            else release = give;
          }),
      );
      reload = () => refresh(value);
      return (
        <Async loading={<p class="wait">Loading…</p>}>
          <p class="done">{value()}</p>
        </Async>
      );
    });
    await settle();
    expect($(host, ".done")!.textContent).toBe("first");
    answer = "second";
    reload();
    await settle();
    // The new answer is out, but the old one is still on screen, not a spinner.
    expect($(host, ".wait")).toBeNull();
    expect($(host, ".done")!.textContent).toBe("first");
    release!();
    await settle();
    expect($(host, ".done")!.textContent).toBe("second");
  });

  it("asks again when its input changes, and shows the answer for the new input", async () => {
    const [id, setId] = createSignal(1);
    const asked: number[] = [];
    const host = mount(() => {
      const value = createMemo(() => {
        asked.push(id());
        return Promise.resolve(`room ${id()}`);
      });
      return (
        <Async>
          <p class="done">{value()}</p>
        </Async>
      );
    });
    await settle();
    expect($(host, ".done")!.textContent).toBe("room 1");
    setId(2);
    await settle();
    expect($(host, ".done")!.textContent).toBe("room 2");
    expect(asked).toEqual([1, 2]);
  });
});
