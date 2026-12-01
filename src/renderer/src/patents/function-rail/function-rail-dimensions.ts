import { isTabletLayout } from "../../shared/tablet-input";
import { FUNCTION_RAIL_EXPANDED_WIDTH } from "./function-rail-state";

export const TABLET_FUNCTION_RAIL_WIDTH = 196;
export const expandedFunctionRailWidth = () =>
  isTabletLayout() ? TABLET_FUNCTION_RAIL_WIDTH : FUNCTION_RAIL_EXPANDED_WIDTH;
