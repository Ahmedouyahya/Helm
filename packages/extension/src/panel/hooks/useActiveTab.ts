import { useEffect, useState } from "react";

export interface ActiveTab {
  id: number;
  url: string;
  title: string;
}

/** The tab the user is looking at in this window, whether or not Helm knows it yet. */
export async function activeTab(): Promise<ActiveTab | null> {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t?.id !== undefined ? { id: t.id, url: t.url ?? "", title: t.title ?? "" } : null;
}

/** activeTab(), kept current as the user switches tabs or a page loads. */
export function useActiveTab(): ActiveTab | null {
  const [tab, setTab] = useState<ActiveTab | null>(null);
  useEffect(() => {
    const read = () => void activeTab().then(setTab);
    read();
    const onUpdated = (_id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (info.url || info.status === "complete") read();
    };
    chrome.tabs.onActivated.addListener(read);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      chrome.tabs.onActivated.removeListener(read);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);
  return tab;
}
