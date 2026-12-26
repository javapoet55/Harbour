import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Animated, StyleSheet, View, type CellRendererProps, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

/**
 * Tasks' drag-to-reorder within one date group (d568989, RootView.swift:1983-1989): each card is
 * `.draggable("nexdo-task:<id>")` with a `.dropDestination` that hands the dragged id and the card it
 * was dropped on to `reorderTask(_:to:tasks:)`. iOS lifts a card after a touch-and-hold; here a
 * long press (`LONG_PRESS_MS`) starts the drag, the card follows the finger, and letting go over
 * another card drops it there — `source` takes `target`'s place. Letting go anywhere else does nothing,
 * as a drop outside a destination does in Swift.
 *
 * Built on react-native-gesture-handler (`Gesture.Pan().activateAfterLongPress`) with the callbacks on
 * the JS thread and React Native's `Animated` for the lift, so it needs no worklets. Moments are passed
 * as not draggable: they never move and are never a drop target (`reorderTask`'s guards).
 *
 * The cards are rows of one virtualized `FlatList`. A drop only ever lands on a card under the finger,
 * and the list neither scrolls nor recycles while a card is held, so every card that can be a target is
 * mounted: a row records its frame when laid out and withdraws it when it unmounts.
 *
 * Use: `<ReorderProvider>` around a `FlatList` with `CellRendererComponent={ReorderableCell}`, keyed by
 * card id, whose cards are wrapped in `ReorderableRow`.
 */

/** About iOS's drag lift delay. */
export const LONG_PRESS_MS = 400;

type Frame = { group: string; draggable: boolean; y: number; height: number };

function createReorder() {
  /** Where each mounted card sits in its cell, and each mounted cell in the list. */
  const cards = new Map<string, Frame>();
  const cells = new Map<string, number>();
  const listeners = new Set<() => void>();
  let lifted: string | null = null;

  const top = (id: string, frame: Frame) => (cells.get(id) ?? 0) + frame.y;

  return {
    cards,
    cells,
    offset: new Animated.Value(0),
    lifted: () => lifted,
    lift: (id: string | null) => {
      if (lifted === id) return;
      lifted = id;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The card of the same group that the held card's centre is over. */
    targetFor: (source: string, translation: number): string | null => {
      const from = cards.get(source);
      if (!from) return null;
      const centre = top(source, from) + from.height / 2 + translation;
      for (const [id, frame] of cards) {
        if (id === source || !frame.draggable || frame.group !== from.group) continue;
        const y = top(id, frame);
        if (centre >= y && centre <= y + frame.height) return id;
      }
      return null;
    },
  };
}

const ReorderContext = createContext<ReturnType<typeof createReorder> | null>(null);

function useReorder() {
  const reorder = useContext(ReorderContext);
  if (!reorder) throw new Error('ReorderProvider is missing.');
  return reorder;
}

export function ReorderProvider({ children }: { children: ReactNode }) {
  const [reorder] = useState(createReorder);
  return <ReorderContext.Provider value={reorder}>{children}</ReorderContext.Provider>;
}

function useLifted(id: string): boolean {
  const reorder = useReorder();
  return useSyncExternalStore(reorder.subscribe, () => reorder.lifted() === id);
}

/** A list cell that knows where it is, and rides above its neighbours while its card is held. */
export function ReorderableCell<T>({ cellKey, children, onFocusCapture, onLayout, style }: CellRendererProps<T>) {
  const { cells } = useReorder();
  const lifted = useLifted(cellKey);
  useEffect(() => () => void cells.delete(cellKey), [cells, cellKey]);
  return (
    <View
      // Never flattened away, so lifting changes its order and nothing about its place in the tree.
      collapsable={false}
      // The list's own focus bookkeeping. `ViewProps` leaves the capture phase out.
      {...{ onFocusCapture }}
      onLayout={(event: LayoutChangeEvent) => {
        cells.set(cellKey, event.nativeEvent.layout.y);
        onLayout?.(event);
      }}
      style={[style, lifted && styles.above]}
    >
      {children}
    </View>
  );
}

export function ReorderableRow({
  id,
  group,
  draggable,
  onDrop,
  onDragChange,
  children,
}: {
  /** The card's id, which is also its key in the list. */
  id: string;
  /** Cards move only within their own group. */
  group: string;
  draggable: boolean;
  /** `reorderTask(source, to: target)`. */
  onDrop: (source: string, target: string, group: string) => void;
  /** The list stops scrolling while a card is held. */
  onDragChange: (dragging: boolean) => void;
  children: ReactNode;
}) {
  const reorder = useReorder();
  const lifted = useLifted(id);

  useEffect(() => {
    const frame = reorder.cards.get(id);
    if (frame) reorder.cards.set(id, { ...frame, group, draggable });
  }, [reorder, id, group, draggable]);
  useEffect(
    () => () => {
      reorder.cards.delete(id);
      // Held when it left the list: no gesture is there any more to let it go.
      if (reorder.lifted() !== id) return;
      reorder.offset.setValue(0);
      reorder.lift(null);
      onDragChange(false);
    },
    [reorder, id, onDragChange],
  );

  const gesture = Gesture.Pan()
    .enabled(draggable)
    .activateAfterLongPress(LONG_PRESS_MS)
    .withTestId(`reorder-${id}`)
    .runOnJS(true)
    .onStart(() => {
      reorder.lift(id);
      onDragChange(true);
    })
    .onUpdate((event) => reorder.offset.setValue(event.translationY))
    .onEnd((event) => {
      const target = reorder.targetFor(id, event.translationY);
      if (target) onDrop(id, target, group);
    })
    .onFinalize(() => {
      reorder.offset.setValue(0);
      reorder.lift(null);
      onDragChange(false);
    });

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        onLayout={(event: LayoutChangeEvent) => {
          const { y, height } = event.nativeEvent.layout;
          reorder.cards.set(id, { group, draggable, y, height });
        }}
        // The lifted card is slightly larger, as the system drag preview.
        style={[styles.card, lifted && [styles.lifted, { transform: [{ translateY: reorder.offset }, { scale: 1.03 }] }]]}
        testID={`reorder-item-${id}`}
      >
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  // The section's `VStack` spacing above each card.
  card: { marginTop: 8 },
  above: { zIndex: 10 },
  lifted: { zIndex: 10, elevation: 8, opacity: 0.95 },
});
