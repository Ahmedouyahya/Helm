// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { type TabData, useTabData } from "../../../packages/extension/src/panel/hooks/useTabData.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount<T>(fetcher: (id: number) => Promise<T>, tabId: number | undefined) {
  const out: { current?: TabData<T> } = {};
  function Probe({ id }: { id: number | undefined }) {
    out.current = useTabData(id, fetcher);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe id={tabId} />));
  return { out, rerender: (id: number | undefined) => act(() => root.render(<Probe id={id} />)) };
}

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("useTabData", () => {
  it("never lets an answer for the previous tab overwrite the current one", async () => {
    const answers = new Map<number, ReturnType<typeof deferred<string>>>();
    const fetcher = (id: number) => {
      const d = deferred<string>();
      answers.set(id, d);
      return d.promise;
    };
    const { out, rerender } = mount(fetcher, 1);
    rerender(2);
    await act(async () => answers.get(2)?.resolve("tab 2"));
    await act(async () => answers.get(1)?.resolve("tab 1"));
    expect(out.current?.data).toBe("tab 2");
  });

  it("keeps the last good data when a reload fails", async () => {
    let n = 0;
    const fetcher = async () => {
      if (++n > 1) throw new Error("offline");
      return "ok";
    };
    const { out } = mount(fetcher, 1);
    await act(async () => {});
    await act(async () => out.current?.reload());
    expect(out.current?.data).toBe("ok");
    expect(out.current?.error).toBe("offline");
  });

  it("does not stack requests while one is in flight", async () => {
    let calls = 0;
    const d = deferred<string>();
    const { out } = mount(() => {
      calls++;
      return d.promise;
    }, 1);
    await act(async () => {
      void out.current?.reload();
      void out.current?.reload();
    });
    expect(calls).toBe(1);
    await act(async () => d.resolve("done"));
  });
});
