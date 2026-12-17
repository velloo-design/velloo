/**
 * Chakra UI's flat-named parts, by the root each one needs above it. A part
 * reads its root's context and throws when mounted alone, and names don't say
 * which is which (`Th` belongs to `Table`, `StatGroup` to nothing).
 */
const PARTS: Record<string, string> = {
  Accordion: "AccordionButton AccordionIcon AccordionItem AccordionPanel",
  Alert: "AlertDescription AlertIcon AlertTitle",
  Avatar: "AvatarBadge",
  Breadcrumb: "BreadcrumbItem BreadcrumbLink BreadcrumbSeparator",
  Card: "CardBody CardFooter CardHeader",
  CircularProgress: "CircularProgressLabel",
  Drawer: "DrawerBody DrawerCloseButton DrawerContent DrawerFooter DrawerHeader DrawerOverlay",
  Editable: "EditableInput EditablePreview EditableTextarea",
  FormErrorMessage: "FormErrorIcon",
  List: "ListIcon ListItem",
  Menu: "MenuButton MenuDivider MenuGroup MenuItem MenuItemOption MenuList MenuOptionGroup",
  Modal: "ModalBody ModalCloseButton ModalContent ModalFooter ModalHeader ModalOverlay",
  NumberInput: "NumberDecrementStepper NumberIncrementStepper NumberInputField NumberInputStepper",
  PinInput: "PinInputField",
  Popover:
    "PopoverAnchor PopoverArrow PopoverBody PopoverCloseButton PopoverContent PopoverFooter PopoverHeader PopoverTrigger",
  RangeSlider: "RangeSliderFilledTrack RangeSliderMark RangeSliderThumb RangeSliderTrack",
  Slider: "SliderFilledTrack SliderMark SliderThumb SliderTrack",
  Stat: "StatArrow StatDownArrow StatHelpText StatLabel StatNumber StatUpArrow",
  Stepper:
    "Step StepDescription StepIcon StepIndicator StepNumber StepSeparator StepStatus StepTitle",
  Table: "TableCaption Tbody Td Tfoot Th Thead Tr",
  Tabs: "Tab TabIndicator TabList TabPanel TabPanels",
  Tag: "TagCloseButton TagLabel TagLeftIcon TagRightIcon",
};

const PART_NAMES = new Set(Object.values(PARTS).flatMap((names) => names.split(" ")));

export const isChakraPart = (packageName: string, exportName: string): boolean =>
  packageName.startsWith("@chakra-ui/") && PART_NAMES.has(exportName);
