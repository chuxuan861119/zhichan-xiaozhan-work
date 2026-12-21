import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BundledInvitation } from "./bundled-invitation";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});
test.each(["关闭邀请函", "下次再说"])("%s waits a full day across launches", (name) => {
  vi.useFakeTimers();
  const a = render(<BundledInvitation />);
  fireEvent.click(screen.getByRole("button", { name }));
  a.unmount();
  render(<BundledInvitation />);
  act(() => vi.advanceTimersByTime(86400000 - 1));
  expect(screen.queryByText("邀请函")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText("邀请函")).toBeTruthy();
});
test("update notice takes priority and opt-out is version scoped", () => {
  const a = render(<BundledInvitation blocked />);
  expect(screen.queryByText("邀请函")).toBeNull();
  a.rerender(<BundledInvitation />);
  fireEvent.click(screen.getByText("不再提示"));
  a.unmount();
  const b = render(<BundledInvitation />);
  expect(screen.queryByText("邀请函")).toBeNull();
  b.rerender(<BundledInvitation version="2.3.1" />);
  expect(screen.getByText("邀请函")).toBeTruthy();
});
