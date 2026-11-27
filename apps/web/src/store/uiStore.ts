import { create } from "zustand";

/** Drawer + dialog state. Deliberately tiny and separate from the run state. */
interface UiState {
  drawerOpen: boolean;
  selectedClaimId: string | null;
  learnMoreOpen: boolean;
  openDrawer: (claimId: string) => void;
  closeDrawer: () => void;
  setLearnMoreOpen: (open: boolean) => void;
}

export const useUiStore = create<UiState>((set) => ({
  drawerOpen: false,
  selectedClaimId: null,
  learnMoreOpen: false,
  openDrawer: (selectedClaimId) => set({ drawerOpen: true, selectedClaimId }),
  closeDrawer: () => set({ drawerOpen: false }),
  setLearnMoreOpen: (learnMoreOpen) => set({ learnMoreOpen }),
}));
