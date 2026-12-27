import Ionicons from '@expo/vector-icons/Ionicons';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { Component, useState, type ReactNode } from 'react';
import { Animated, Image, PanResponder, Pressable, StyleSheet, View, type GestureResponderHandlers, type ImageSourcePropType, type StyleProp, type ViewStyle } from 'react-native';

import type { GroceryItem } from '../../api/shopping';
import { FittedText } from '../../components/AskParts';
import { KeyboardLift } from '../../components/keyboard';
import { withAlpha } from '../../components/SignInBackdrop';
import { Text } from '../../components/Text';
import { brand, isAndroid, linearGradientStops, useTheme } from '../../theme';
import { systemColors, type IconName } from '../moments/components';
import { amountLabel, artworkFor, listNotes, supportsFoodAlternatives, type GroceryAsset } from './model';

/** The five bundled illustrations (ios/Media.xcassets/grocery-*.imageset), downscaled from 1254 px to 256 px: they draw at 44 dp, 176 px even at xxxhdpi. */
export const GROCERY_ASSETS: Record<GroceryAsset, ImageSourcePropType> = {
  banana: require('../../../assets/grocery/banana.png'),
  eggs: require('../../../assets/grocery/eggs.png'),
  mango: require('../../../assets/grocery/mango.png'),
  milk: require('../../../assets/grocery/milk.png'),
  onion: require('../../../assets/grocery/onion.png'),
  tomato: require('../../../assets/grocery/tomato.png'),
};

/**
 * `GroceryArtwork` (ios/App/ShoppingViews.swift:363-402): the attached photo, else the bundled
 * illustration, else an emoji — 40×44, in its own colours, hidden from accessibility.
 *
 * An image that fails to load falls through to the next stage, as Swift's does when the data does
 * not decode (see `artworkFor`). On Android the slot shows a neutral basket tile until the picture
 * has loaded, so a row is never an empty gap and every row's text lines up
 * (docs/android-polish.md, "Grocery image placeholder").
 */
export function GroceryArtwork({ item }: { item: Pick<GroceryItem, 'name' | 'category' | 'imageData'> }) {
  const theme = useTheme();
  // Which stored photo failed, and whether the illustration failed. Keyed by the data, so editing the
  // item's photo tries again.
  const [brokenPhoto, setBrokenPhoto] = useState<string | null>(null);
  const [brokenAsset, setBrokenAsset] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const artwork = artworkFor(item, { photo: brokenPhoto !== null && brokenPhoto === item.imageData, asset: brokenAsset });
  const key = artwork.kind === 'photo' ? `photo:${artwork.base64}` : artwork.kind === 'asset' ? `asset:${artwork.asset}` : null;
  const placeholder =
    isAndroid() && key !== null && loaded !== key ? (
      <View
        style={[styles.placeholder, { backgroundColor: theme.colors.fieldSurface, borderColor: theme.colors.fieldBorder }]}
        testID="grocery-artwork-placeholder"
      >
        <Ionicons name="basket-outline" size={20} color={theme.colors.secondary} />
      </View>
    ) : null;
  return (
    <View style={styles.artwork} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="grocery-artwork">
      {placeholder}
      {artwork.kind === 'photo' ? (
        <Image
          source={{ uri: `data:image/jpeg;base64,${artwork.base64}` }}
          onError={() => setBrokenPhoto(artwork.base64)}
          onLoad={() => setLoaded(key)}
          style={styles.photo}
          testID="grocery-artwork-photo"
        />
      ) : artwork.kind === 'asset' ? (
        <Image
          source={GROCERY_ASSETS[artwork.asset]}
          onError={() => setBrokenAsset(true)}
          onLoad={() => setLoaded(key)}
          resizeMode="contain"
          style={styles.fill}
          testID={`grocery-artwork-${artwork.asset}`}
        />
      ) : (
        <Text style={styles.emoji} testID="grocery-artwork-emoji">
          {artwork.emoji}
        </Text>
      )}
    </View>
  );
}

/**
 * The SF Symbols `listTile` uses that Ionicons has no single glyph for: `doc.badge.plus` is a page with
 * a plus badge at its lower leading corner, and `arrow.counterclockwise` is Ionicons' circular arrow
 * mirrored.
 */
export type ListSymbol = IconName | 'doc.badge.plus' | 'arrow.counterclockwise';

/** `listTile(_:color:)` (ShoppingViews.swift:139-142): a `.title2` symbol on a 48pt tile at 12%. */
export function ListTile({ icon, color }: { icon: ListSymbol; color: string }) {
  let glyph;
  if (icon === 'doc.badge.plus') {
    glyph = (
      <View>
        <Ionicons name="document-outline" size={24} color={color} />
        <View style={[styles.badge, { backgroundColor: color }]}>
          <Ionicons name="add" size={10} color="#FFFFFF" />
        </View>
      </View>
    );
  } else if (icon === 'arrow.counterclockwise') {
    glyph = <Ionicons name="refresh" size={24} color={color} style={styles.mirrored} />;
  } else glyph = <Ionicons name={icon} size={24} color={color} />;
  return <View style={[styles.listTile, { backgroundColor: withAlpha(color, 0.12) }]}>{glyph}</View>;
}

/** `shoppingIcon` (ShoppingViews.swift:30): the green cart on a 56pt tile. */
export function ShoppingIcon() {
  return (
    <View style={[styles.shoppingIcon, { backgroundColor: withAlpha(systemColors.green, 0.14) }]}>
      <Ionicons name="cart" size={28} color={systemColors.green} />
    </View>
  );
}

/** The price opens Budget & cart independently of the edit, checkbox and alternatives targets. */
export function GroceryRow({
  row,
  readOnly = false,
  onToggle,
  onEdit,
  onAlternatives,
  onPrice,
}: {
  row: GroceryItem;
  readOnly?: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onAlternatives: () => void;
  onPrice?: () => void;
}) {
  const notes = listNotes(row.notes);
  const amount = amountLabel(row);
  const theme = useTheme();
  return (
    <View style={styles.row}>
      {/* `checkmark.square.fill` in nexdoBlue / `square` in nexdoSecondary at 65%, `.title3`. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={row.checked ? `Uncheck ${row.name}` : `Check ${row.name}`}
        accessibilityState={{ disabled: readOnly, checked: row.checked }}
        disabled={readOnly}
        onPress={onToggle}
        hitSlop={8}
        testID={`grocery-check-${row.id}`}
      >
        <Ionicons name={row.checked ? 'checkbox' : 'square-outline'} size={22} color={row.checked ? brand.nexdoBlue : withAlpha(theme.colors.secondary, 0.65)} />
      </Pressable>
      <View style={styles.rowBody}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit ${row.name}`}
          accessibilityValue={{ text: [amount, notes].filter(Boolean).join(', ') }}
          disabled={readOnly}
          onPress={onEdit}
          style={StyleSheet.absoluteFill}
          testID={`grocery-edit-${row.id}`}
        />
        <View pointerEvents="none">
          <GroceryArtwork item={row} />
        </View>
        <View style={styles.rowText} pointerEvents="box-none">
          <Text accessible={false} pointerEvents="none" style={[styles.name, { color: theme.colors.ink, textDecorationLine: row.checked ? 'line-through' : 'none' }]}>{row.name}</Text>
          <View style={styles.amountLine} pointerEvents="box-none" testID={`grocery-details-${row.id}`}>
            <Text accessible={false} pointerEvents="none" style={[styles.caption, { color: theme.colors.secondary }]} testID={`grocery-amount-${row.id}`}>
              {amount}
            </Text>
            {row.priceCents != null && onPrice && (
              <Pressable accessibilityRole="button" accessibilityHint="Opens Budget & cart" onPress={onPrice} hitSlop={4}>
                <Text style={[styles.caption, { color: theme.colors.link }]}>{`$${(row.priceCents / 100).toFixed(2)} each`}</Text>
              </Pressable>
            )}
          </View>
          {notes !== '' && (
            <Text accessible={false} pointerEvents="none" numberOfLines={1} style={[styles.caption2, { color: theme.colors.secondaryLabel }]}>
              {notes}
            </Text>
          )}
        </View>
      </View>
      {/* Food only (`if row.supportsFoodAlternatives`, ShoppingViews.swift:855). */}
      {supportsFoodAlternatives(row) ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Show alternatives for ${row.name}`}
          disabled={readOnly}
          onPress={onAlternatives}
          style={styles.star}
          testID={`grocery-star-${row.id}`}
        >
          <Ionicons name="star" size={19} color={brand.nexdoBlue} />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Where iOS starts a `List` row's separator: under the row's first `Text`. An emoji artwork IS a
 * `Text`, so its row's line starts under the emoji; a photo or an illustration is an `Image`, so the
 * line starts under the name (`shopping-detail-redesign`: 69 pt against 117 pt from the screen edge).
 */
export function grocerySeparatorInset(row: Pick<GroceryItem, 'name' | 'category' | 'imageData'>): number {
  // Row inset 18, checkbox 20, spacing 11 — then the artwork's 40 and another 11 before the name. An
  // emoji's glyph starts about 3 pt inside its 40 pt frame.
  const artwork = 18 + 20 + 11;
  return artworkFor(row).kind === 'emoji' ? artwork + 3 : artwork + 40 + 11;
}

/** `categoryLabel(_:)` (ShoppingViews.swift:397-399). */
export function categoryLabel(category: string): string {
  if (category === 'Dairy & Eggs') return 'Dairy';
  if (category === 'Meat & Seafood') return 'Meat';
  return category;
}

/** `categoryChip(_:count:)` (ShoppingViews.swift:388-396): "Label (N)", solid blue when selected. */
export function CategoryChip({ category, count, selected, onPress }: { category: string; count: number; selected: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: selected ? brand.nexdoBlue : withAlpha(brand.nexdoIndigo, 0.06) }]}
      testID={`chip-${category}`}
    >
      <Text style={[styles.chipText, { color: selected ? '#FFFFFF' : theme.colors.secondary }]}>{`${categoryLabel(category)} (${count})`}</Text>
    </Pressable>
  );
}

/** The width of the revealed Delete action. */
const SWIPE_ACTION = 82;

/**
 * `.swipeActions { Button("Delete", role: .destructive) { … } }` (ShoppingViews.swift:275): swipe left
 * to reveal Delete, or all the way across to delete at once, as a full swipe does on iOS. Built on
 * `PanResponder` and `Animated`, so it needs no native module. Screen readers get it as the "Delete"
 * custom action, the way iOS offers a swipe action to VoiceOver.
 */
/** `disabled`: `.disabled(readOnly)` on the action (ShoppingViews.swift:320) — a completed list's rows do not swipe. */
type SwipeProps = { children: ReactNode; onDelete: () => void; disabled?: boolean; testID?: string };

/**
 * A class, because the recogniser is created once and keeps mutable gesture state (the row width, the
 * resting offset) that must never trigger a render — exactly what instance fields are for.
 */
export class SwipeToDelete extends Component<SwipeProps, { revealed: boolean }> {
  state = { revealed: false };
  private offset = new Animated.Value(0);
  private base = 0;
  private width = 0;

  private settle = (to: number) => {
    this.base = to;
    this.setState({ revealed: to !== 0 });
    Animated.spring(this.offset, { toValue: to, useNativeDriver: true, bounciness: 0 }).start();
  };

  private responder = PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => !this.props.disabled && Math.abs(gesture.dx) > 10 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
    onPanResponderGrant: () => this.setState({ revealed: true }),
    onPanResponderMove: (_, gesture) => this.offset.setValue(Math.min(0, this.base + gesture.dx)),
    onPanResponderRelease: (_, gesture) => {
      const at = this.base + gesture.dx;
      if (this.width > 0 && at < -this.width * 0.6) {
        this.base = 0;
        Animated.timing(this.offset, { toValue: -this.width, duration: 160, useNativeDriver: true }).start(() => this.props.onDelete());
      } else this.settle(at < -SWIPE_ACTION / 2 ? -SWIPE_ACTION : 0);
    },
    onPanResponderTerminate: () => this.settle(0),
  });

  render() {
    const { children, onDelete, disabled = false, testID } = this.props;
    return (
      <View
        accessibilityActions={disabled ? [] : [{ name: 'delete', label: 'Delete' }]}
        onAccessibilityAction={(event) => {
          if (!disabled && event.nativeEvent.actionName === 'delete') onDelete();
        }}
        onLayout={(event) => {
          this.width = event.nativeEvent.layout.width;
        }}
        style={styles.swipe}
        testID={testID}
      >
        {this.state.revealed ? (
          <View style={styles.swipeActions}>
            <SwipeDeleteButton
              onPress={() => {
                this.settle(0);
                onDelete();
              }}
              testID={testID ? `${testID}-delete` : undefined}
            />
          </View>
        ) : null}
        <SwipeSurface offset={this.offset} handlers={this.responder.panHandlers}>
          {children}
        </SwipeSurface>
      </View>
    );
  }
}

function SwipeDeleteButton({ onPress, testID }: { onPress: () => void; testID?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Delete" onPress={onPress} style={styles.swipeDelete} testID={testID}>
      <Text style={styles.swipeDeleteText}>Delete</Text>
    </Pressable>
  );
}

function SwipeSurface({ children, offset, handlers }: { children: ReactNode; offset: Animated.Value; handlers: GestureResponderHandlers }) {
  const theme = useTheme();
  return (
    <Animated.View {...handlers} style={{ backgroundColor: theme.colors.surface, transform: [{ translateX: offset }] }}>
      {children}
    </Animated.View>
  );
}

/** `NexdoTheme.gradient`: magenta → indigo → blue, leading to trailing. */
export const SHOPPING_GRADIENT = linearGradientStops([brand.nexdoMagenta, brand.nexdoIndigo, brand.nexdoBlue]);

/**
 * Global pattern 13: `safeAreaInset(edge: .bottom, spacing: 0)` holding the buttons on
 * `.ultraThinMaterial`, with a half-opacity `Divider` along the top. The content scrolls underneath,
 * so the bar floats over it and the screen pads its scroll content by the bar's measured height.
 *
 * On Android it rides up on top of the keyboard (`KeyboardLift`); iOS keeps it where it was.
 */
export function StickyActionBar({ children, onHeight, style, testID }: { children: ReactNode; onHeight?: (height: number) => void; style?: StyleProp<ViewStyle>; testID?: string }) {
  const theme = useTheme();
  return (
    <KeyboardLift onLayout={(event) => onHeight?.(event.nativeEvent.layout.height)} style={[styles.stickyBar, { backgroundColor: theme.colors.glassFill }, style]} testID={testID}>
      <BlurView intensity={40} tint={theme.scheme === 'dark' ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
      <View pointerEvents="none" style={[styles.stickyDivider, { backgroundColor: withAlpha(theme.colors.separator, 0.5) }]} />
      {children}
    </KeyboardLift>
  );
}

/**
 * `shoppingActions` (ShoppingViews.swift:394-412): Complete Shopping (gradient) and Recommendations
 * (outlined), both disabled while the store is busy. Each label is
 * `.lineLimit(2).minimumScaleFactor(0.78)`: it wraps between words and shrinks rather than split one.
 */
export function ShoppingActionBar({ start, busy, onComplete, onRecommendations, onHeight }: { start?:boolean;busy: boolean; onComplete: () => void; onRecommendations: () => void; onHeight?: (height: number) => void }) {
  const theme = useTheme();
  // `Color.nexdoActionForeground` (61788dc): white in dark, the brand indigo in light, for the Recommendations
  // label and its sparkles (`shopping-list-detail-v4-dark`). The shared token since Run C (§63).
  const actionForeground = theme.colors.actionForeground;
  return (
    <StickyActionBar onHeight={onHeight} style={styles.actionBar} testID="shopping-actions">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={start?'Start shopping':'Complete Shopping'}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={onComplete}
        style={styles.actionButton}
        testID={start?'shopping-start':'shopping-complete-trip'}
      >
        <LinearGradient colors={SHOPPING_GRADIENT} end={{ x: 1, y: 0.5 }} start={{ x: 0, y: 0.5 }} style={[styles.actionFill, busy && styles.dimmed]}>
          <Ionicons name={start?'cart':'checkmark-circle'} size={18} color="#FFFFFF" />
          <FittedText containerStyle={styles.actionLabel} minimumFontScale={0.78} numberOfLines={2} style={[styles.actionText, { color: '#FFFFFF' }]}>
            {start?'Start shopping':'Complete Shopping'}
          </FittedText>
        </LinearGradient>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Recommendations"
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={onRecommendations}
        style={[styles.actionButton, styles.actionFill, busy && styles.dimmed, { backgroundColor: theme.colors.surface, borderColor: withAlpha(brand.nexdoIndigo, 0.22), borderWidth: 1 }]}
        testID="shopping-ai-recommendations"
      >
        <Ionicons name="sparkles" size={18} color={actionForeground} />
        <FittedText containerStyle={styles.actionLabel} minimumFontScale={0.78} numberOfLines={2} style={[styles.actionText, { color: actionForeground }]}>
          Recommendations
        </FittedText>
      </Pressable>
    </StickyActionBar>
  );
}

const styles = StyleSheet.create({
  artwork: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  photo: { width: 40, height: 44, borderRadius: 8 },
  fill: { width: 40, height: 44 },
  // Android: the empty-slot tile, drawn under a picture until it has loaded. Same 40×44 and radius as a photo.
  placeholder: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 40,
    height: 44,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emoji: { fontSize: 29, lineHeight: 36 },
  listTile: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', left: -3, bottom: -2, width: 12, height: 12, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  mirrored: { transform: [{ scaleX: -1 }] },
  shoppingIcon: { width: 56, height: 56, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  // `HStack(spacing: 11) … .padding(.vertical, 5)` inside the List row's own insets.
  row: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 5 },
  rowBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 11 },
  rowText: { flex: 1, gap: 3 },
  amountLine: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 12, rowGap: 3 },
  // `.subheadline.weight(.semibold)`, `.caption`, `.caption2`
  name: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  caption: { fontSize: 12, lineHeight: 16 },
  caption2: { fontSize: 11, lineHeight: 13 },
  star: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  // `.padding(.horizontal, 13).padding(.vertical, 8)`, `.caption.weight(.semibold)`, `Capsule()`
  chip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999 },
  chipText: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  swipe: { overflow: 'hidden' },
  swipeActions: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, flexDirection: 'row', justifyContent: 'flex-end' },
  swipeDelete: { width: SWIPE_ACTION, backgroundColor: '#D6156B', alignItems: 'center', justifyContent: 'center' },
  swipeDeleteText: { color: '#FFFFFF', fontSize: 15, lineHeight: 20, fontWeight: '600' },
  stickyBar: { position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden' },
  stickyDivider: { position: 'absolute', left: 0, right: 0, top: 0, height: StyleSheet.hairlineWidth },
  // `HStack(spacing: 10) … .padding(.horizontal, 16).padding(.vertical, 10)`
  actionBar: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
  actionButton: { flex: 1, borderRadius: 17 },
  // `.frame(maxWidth: .infinity, minHeight: 52)`, radius 17; the `Label` centred.
  actionFill: { minHeight: 52, borderRadius: 17, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, gap: 8 },
  actionText: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  actionLabel: { flexShrink: 1 },
  dimmed: { opacity: 0.55 },
});
