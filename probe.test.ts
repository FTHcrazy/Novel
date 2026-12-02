import { describe, it } from "vitest";
describe("probe", () => {
  it("store", async () => {
    await import("./src/windows/NovelWindow/pages/NovelPage/store/useNovelViewStore");
  });
  it("viewstate", async () => {
    await import("./src/windows/NovelWindow/pages/NovelPage/hooks/useNovelViewState");
  });
});
