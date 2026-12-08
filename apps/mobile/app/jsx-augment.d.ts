/**
 * Properties and events that @nativescript/core 9 has but svelte-native 5.0.0-rc.1's generated JSX
 * types (written against an older core) do not list. Each one is used in the app and works at
 * runtime; this only teaches svelte-check about them.
 */

import type { CoreTypes, EventData, Span } from '@nativescript/core';

declare global {
  namespace svelteNative.JSX {
    interface ViewAttributes {
      maxWidth?: CoreTypes.PercentLengthType;
      maxHeight?: CoreTypes.PercentLengthType;
      /** Android: which edges a view may draw under (status and navigation bars). */
      androidOverflowEdge?: CoreTypes.AndroidOverflow;
      /** iOS: VoiceOver ignores everything outside this view while it is shown. */
      accessibilityViewIsModal?: boolean;
      /** Fired after the view is laid out at a new size (the picture crop screen measures by it). */
      onlayoutChanged?: (args: EventData) => void;
    }
    interface TextBaseAttributes {
      maxLines?: CoreTypes.MaxLinesType;
    }
    interface LabelAttributes {
      maxLines?: CoreTypes.MaxLinesType;
    }
    interface TextViewAttributes {
      maxLines?: CoreTypes.MaxLinesType;
    }
    interface SpanAttributes {
      onlinkTap?: (args: EventData & { object: Span }) => void;
    }
    interface TextFieldAttributes {
      onreturnPress?: (args: EventData) => void;
    }
    interface SearchBarAttributes {
      onclear?: (args: EventData) => void;
    }
  }
}

export {};
