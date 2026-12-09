import {
  Alert,
  Avatar,
  Badge,
  Box,
  Breadcrumb,
  Button,
  Card,
  Checkbox,
  Container,
  chakra,
  Field,
  Flex,
  Grid,
  GridItem,
  Heading,
  HStack,
  IconButton,
  Input,
  List,
  NativeSelect,
  Progress,
  RadioGroup,
  Separator,
  Skeleton,
  Slider,
  Spacer,
  Stack,
  Stat,
  Switch,
  Table,
  Tabs,
  Tag,
  Text,
  Textarea,
  VStack,
} from "@chakra-ui/react";
import {
  Gradient as VellooGradient,
  Icon as VellooIcon,
  Image as VellooImage,
  Layer as VellooLayer,
  Placeholder as VellooPlaceholder,
  Prose as VellooProse,
  SVG as VellooSVG,
} from "@velloo/helpers";
import type { ComponentRegistry } from "@velloo/provider";
import * as overlays from "./overlays.ts";

// `chakra()` makes the `css` channel and style props resolve through the same
// theme/runtime as native Chakra primitives while preserving each helper's
// Velloo-specific behavior. It treats every prop named like a CSS property as
// a style, so a helper prop that shares the name (`content`, `fill`, `top`)
// has to be forwarded or the helper never sees it.
const helperRegistry: ComponentRegistry = {
  Icon: chakra(VellooIcon),
  Image: chakra(
    VellooImage,
    {
      // Velloo's fill-mode Image owns a wrapper. Keep layout styles (including
      // width/height) on that root, and let ordinary Chakra `objectFit` /
      // `objectPosition` values flow through to the actual child image.
      base: {
        objectFit: "cover",
        objectPosition: "50% 50%",
        "& > img": { objectFit: "inherit", objectPosition: "inherit" },
      },
    },
    { forwardProps: ["fill"] },
  ),
  Placeholder: chakra(VellooPlaceholder),
  SVG: chakra(VellooSVG, {}, { forwardProps: ["content", "color"] }),
  Layer: chakra(VellooLayer, {}, { forwardProps: ["top", "right", "bottom", "left"] }),
  Gradient: chakra(VellooGradient),
  Prose: chakra(VellooProse),
};

/**
 * The runtime registry for chakra-native folders: design `$ref` ids → real
 * Chakra v3 components, SSR'd in-process via the adapter's emotion render
 * pass. A compound part's id is its dotted export flattened (`Card.Root` ⇒
 * `CardRoot`), because neither a manifest id nor a `$ref` can carry a dot; the
 * manifest records the dotted export as `nativeExport`, so compose reads
 * `<Card.Root>` and emitted code names it directly. The overlay compositions
 * are canvas-safe shims (`overlays.ts`). Chakra's own `Icon`/`Image` are
 * deliberately not registered — those ids belong to the framework-neutral
 * velloo helpers (Icon → lucide), like on the MUI/antd folders.
 */
export const registry: ComponentRegistry = {
  // layout
  Box,
  Container,
  Flex,
  Grid,
  GridItem,
  HStack,
  Spacer,
  Stack,
  VStack,
  // surfaces + data display
  AlertRoot: Alert.Root,
  AlertIndicator: Alert.Indicator,
  AlertContent: Alert.Content,
  AlertTitle: Alert.Title,
  AlertDescription: Alert.Description,
  AvatarRoot: Avatar.Root,
  AvatarImage: Avatar.Image,
  AvatarFallback: Avatar.Fallback,
  Badge,
  CardRoot: Card.Root,
  CardHeader: Card.Header,
  CardTitle: Card.Title,
  CardDescription: Card.Description,
  CardBody: Card.Body,
  CardFooter: Card.Footer,
  ProgressRoot: Progress.Root,
  ProgressTrack: Progress.Track,
  ProgressRange: Progress.Range,
  ProgressLabel: Progress.Label,
  ProgressValueText: Progress.ValueText,
  Separator,
  Skeleton,
  StatRoot: Stat.Root,
  StatLabel: Stat.Label,
  StatValueText: Stat.ValueText,
  StatHelpText: Stat.HelpText,
  StatUpIndicator: Stat.UpIndicator,
  StatDownIndicator: Stat.DownIndicator,
  TagRoot: Tag.Root,
  TagLabel: Tag.Label,
  // typography
  Heading,
  Text,
  // controls
  Button,
  IconButton,
  Input,
  Textarea,
  FieldRoot: Field.Root,
  FieldLabel: Field.Label,
  FieldHelperText: Field.HelperText,
  FieldErrorText: Field.ErrorText,
  NativeSelectRoot: NativeSelect.Root,
  NativeSelectField: NativeSelect.Field,
  NativeSelectIndicator: NativeSelect.Indicator,
  CheckboxRoot: Checkbox.Root,
  CheckboxHiddenInput: Checkbox.HiddenInput,
  CheckboxControl: Checkbox.Control,
  CheckboxIndicator: Checkbox.Indicator,
  CheckboxLabel: Checkbox.Label,
  RadioGroupRoot: RadioGroup.Root,
  RadioGroupItem: RadioGroup.Item,
  RadioGroupItemHiddenInput: RadioGroup.ItemHiddenInput,
  RadioGroupItemIndicator: RadioGroup.ItemIndicator,
  RadioGroupItemText: RadioGroup.ItemText,
  SwitchRoot: Switch.Root,
  SwitchHiddenInput: Switch.HiddenInput,
  SwitchControl: Switch.Control,
  SwitchThumb: Switch.Thumb,
  SwitchLabel: Switch.Label,
  SliderRoot: Slider.Root,
  SliderControl: Slider.Control,
  SliderTrack: Slider.Track,
  SliderRange: Slider.Range,
  SliderThumbs: Slider.Thumbs,
  // data
  BreadcrumbRoot: Breadcrumb.Root,
  BreadcrumbList: Breadcrumb.List,
  BreadcrumbItem: Breadcrumb.Item,
  BreadcrumbLink: Breadcrumb.Link,
  BreadcrumbCurrentLink: Breadcrumb.CurrentLink,
  BreadcrumbSeparator: Breadcrumb.Separator,
  ListRoot: List.Root,
  ListItem: List.Item,
  TableScrollArea: Table.ScrollArea,
  TableRoot: Table.Root,
  TableHeader: Table.Header,
  TableBody: Table.Body,
  TableRow: Table.Row,
  TableColumnHeader: Table.ColumnHeader,
  TableCell: Table.Cell,
  TableCaption: Table.Caption,
  TabsRoot: Tabs.Root,
  TabsList: Tabs.List,
  TabsTrigger: Tabs.Trigger,
  TabsContent: Tabs.Content,
  TabsIndicator: Tabs.Indicator,
  // overlays (canvas-safe shims)
  ...overlays,
  // Framework-neutral behavior, wrapped so Chakra's style channel styles the
  // helper root just like it styles Box/Button/Card.
  ...helperRegistry,
};
