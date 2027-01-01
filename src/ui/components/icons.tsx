// Same wrapper as mousse/src/renderer/lib/icons.tsx: Hugeicons Stroke Rounded at stroke 1.5, exported under the
// desktop's names with the desktop's icon for each name, so screens read the same. The default size is 18, a step up
// from the desktop's 16 for touch, as the phone's type and controls are.
import { forwardRef, useId, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from 'react'
import './mascotIcon.css'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react'
import Alert02Icon from '@hugeicons/core-free-icons/Alert02Icon'
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon'
import Archive01Icon from '@hugeicons/core-free-icons/Archive01Icon'
import ArchiveRestoreIcon from '@hugeicons/core-free-icons/ArchiveRestoreIcon'
import PinOffIcon from '@hugeicons/core-free-icons/PinOffIcon'
import SmileIcon from '@hugeicons/core-free-icons/SmileIcon'
import SmilePlusIcon from '@hugeicons/core-free-icons/SmilePlusIcon'
import KeyboardIcon from '@hugeicons/core-free-icons/KeyboardIcon'
import File02Icon from '@hugeicons/core-free-icons/File02Icon'
import Camera01Icon from '@hugeicons/core-free-icons/Camera01Icon'
import HelpCircleIcon from '@hugeicons/core-free-icons/HelpCircleIcon'
import Globe02Icon from '@hugeicons/core-free-icons/Globe02Icon'
import PictureInPictureOnIcon from '@hugeicons/core-free-icons/PictureInPictureOnIcon'
import FullScreenIcon from '@hugeicons/core-free-icons/FullScreenIcon'
import MinimizeScreenIcon from '@hugeicons/core-free-icons/MinimizeScreenIcon'
import PauseIcon from '@hugeicons/core-free-icons/PauseIcon'
import PlayIcon from '@hugeicons/core-free-icons/PlayIcon'
import Shield01Icon from '@hugeicons/core-free-icons/Shield01Icon'
import Brain01Icon from '@hugeicons/core-free-icons/Brain01Icon'
import Notification02Icon from '@hugeicons/core-free-icons/Notification02Icon'
import NotificationOff02Icon from '@hugeicons/core-free-icons/NotificationOff02Icon'
import ArrowTurnBackwardIcon from '@hugeicons/core-free-icons/ArrowTurnBackwardIcon'
import ArrowTurnForwardIcon from '@hugeicons/core-free-icons/ArrowTurnForwardIcon'
import WorkflowCircle03Icon from '@hugeicons/core-free-icons/WorkflowCircle03Icon'
import ArrowDataTransferHorizontalIcon from '@hugeicons/core-free-icons/ArrowDataTransferHorizontalIcon'
import ShuffleIcon from '@hugeicons/core-free-icons/ShuffleIcon'
import ArrowDown02Icon from '@hugeicons/core-free-icons/ArrowDown02Icon'
import ArrowUp01Icon from '@hugeicons/core-free-icons/ArrowUp01Icon'
import Attachment01Icon from '@hugeicons/core-free-icons/Attachment01Icon'
import Copy01Icon from '@hugeicons/core-free-icons/Copy01Icon'
import Delete02Icon from '@hugeicons/core-free-icons/Delete02Icon'
import Edit02Icon from '@hugeicons/core-free-icons/Edit02Icon'
import GridViewIcon from '@hugeicons/core-free-icons/GridViewIcon'
import HammerIcon from '@hugeicons/core-free-icons/HammerIcon'
import Infinity01Icon from '@hugeicons/core-free-icons/Infinity01Icon'
import SparklesIcon from '@hugeicons/core-free-icons/SparklesIcon'
import StarIcon from '@hugeicons/core-free-icons/StarIcon'
import Task01Icon from '@hugeicons/core-free-icons/Task01Icon'
import Image01Icon from '@hugeicons/core-free-icons/Image01Icon'
import MoreHorizontalIcon from '@hugeicons/core-free-icons/MoreHorizontalIcon'
import Add01Icon from '@hugeicons/core-free-icons/Add01Icon'
import Key01Icon from '@hugeicons/core-free-icons/Key01Icon'
import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon'
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon'
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon'
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon'
import ArrowUp02Icon from '@hugeicons/core-free-icons/ArrowUp02Icon'
import BubbleChatIcon from '@hugeicons/core-free-icons/BubbleChatIcon'
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon'
import CheckmarkCircle02Icon from '@hugeicons/core-free-icons/CheckmarkCircle02Icon'
import AppleIcon from '@hugeicons/core-free-icons/AppleIcon'
import WindowsNewIcon from '@hugeicons/core-free-icons/WindowsNewIcon'
import ComputerIcon from '@hugeicons/core-free-icons/ComputerIcon'
import PaletteIcon from '@hugeicons/core-free-icons/PaletteIcon'
import CrownIcon from '@hugeicons/core-free-icons/CrownIcon'
import Folder01Icon from '@hugeicons/core-free-icons/Folder01Icon'
import FolderAddIcon from '@hugeicons/core-free-icons/FolderAddIcon'
import InformationCircleIcon from '@hugeicons/core-free-icons/InformationCircleIcon'
import Link01Icon from '@hugeicons/core-free-icons/Link01Icon'
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon'
import Logout01Icon from '@hugeicons/core-free-icons/Logout01Icon'
import Mail01Icon from '@hugeicons/core-free-icons/Mail01Icon'
import MailOpen01Icon from '@hugeicons/core-free-icons/MailOpen01Icon'
import PinIcon from '@hugeicons/core-free-icons/PinIcon'
import QrCodeIcon from '@hugeicons/core-free-icons/QrCodeIcon'
import RefreshIcon from '@hugeicons/core-free-icons/RefreshIcon'
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon'
import Settings01Icon from '@hugeicons/core-free-icons/Settings01Icon'
import SmartPhone01Icon from '@hugeicons/core-free-icons/SmartPhone01Icon'
import SquareLock01Icon from '@hugeicons/core-free-icons/SquareLock01Icon'
import UserAdd01Icon from '@hugeicons/core-free-icons/UserAdd01Icon'
import SquareUnlock01Icon from '@hugeicons/core-free-icons/SquareUnlock01Icon'
import StopIcon from '@hugeicons/core-free-icons/StopIcon'
import Undo02Icon from '@hugeicons/core-free-icons/Undo02Icon'
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon'
import UserCircleIcon from '@hugeicons/core-free-icons/UserCircleIcon'
import UserIcon from '@hugeicons/core-free-icons/UserIcon'
import UserMultiple02Icon from '@hugeicons/core-free-icons/UserMultiple02Icon'
import Wrench01Icon from '@hugeicons/core-free-icons/Wrench01Icon'
import BubbleChatAddIcon from '@hugeicons/core-free-icons/BubbleChatAddIcon'
import FolderLibraryIcon from '@hugeicons/core-free-icons/FolderLibraryIcon'
import FolderOpenIcon from '@hugeicons/core-free-icons/FolderOpenIcon'
import GitBranchIcon from '@hugeicons/core-free-icons/GitBranchIcon'
import MessageMultiple01Icon from '@hugeicons/core-free-icons/MessageMultiple01Icon'
import Structure01Icon from '@hugeicons/core-free-icons/Structure01Icon'
import Mic01Icon from '@hugeicons/core-free-icons/Mic01Icon'
import MicOff01Icon from '@hugeicons/core-free-icons/MicOff01Icon'
import AudioWave01Icon from '@hugeicons/core-free-icons/AudioWave01Icon'
import VolumeHighIcon from '@hugeicons/core-free-icons/VolumeHighIcon'
import Download04Icon from '@hugeicons/core-free-icons/Download04Icon'
import SquareIcon from '@hugeicons/core-free-icons/SquareIcon'
import FlashIcon from '@hugeicons/core-free-icons/FlashIcon'
import MagicWand01Icon from '@hugeicons/core-free-icons/MagicWand01Icon'
import ShieldCheckIcon from '@hugeicons/core-free-icons/ShieldCheckIcon'
import ShieldOffIcon from '@hugeicons/core-free-icons/ShieldOffIcon'
import SignalNo01Icon from '@hugeicons/core-free-icons/SignalNo01Icon'
import SignalLow01Icon from '@hugeicons/core-free-icons/SignalLow01Icon'
import SignalMedium01Icon from '@hugeicons/core-free-icons/SignalMedium01Icon'
import SignalFull01Icon from '@hugeicons/core-free-icons/SignalFull01Icon'
import Activity01Icon from '@hugeicons/core-free-icons/Activity01Icon'
import AppWindowIcon from '@hugeicons/core-free-icons/AppWindowIcon'
import BookOpen01Icon from '@hugeicons/core-free-icons/BookOpen01Icon'
import BrowserIcon from '@hugeicons/core-free-icons/BrowserIcon'
import CancelCircleIcon from '@hugeicons/core-free-icons/CancelCircleIcon'
import CheckListIcon from '@hugeicons/core-free-icons/CheckListIcon'
import Share08Icon from '@hugeicons/core-free-icons/Share08Icon'
import TextSelectionIcon from '@hugeicons/core-free-icons/TextSelectionIcon'
import CheckmarkSquare02Icon from '@hugeicons/core-free-icons/CheckmarkSquare02Icon'
import CircleDotDashedIcon from '@hugeicons/core-free-icons/CircleDotDashedIcon'
import CircleGaugeIcon from '@hugeicons/core-free-icons/CircleGaugeIcon'
import CircleIcon from '@hugeicons/core-free-icons/CircleIcon'
import Coins01Icon from '@hugeicons/core-free-icons/Coins01Icon'
import ComputerTerminal01Icon from '@hugeicons/core-free-icons/ComputerTerminal01Icon'
import TerminalIcon from '@hugeicons/core-free-icons/TerminalIcon'
import FileCodeIcon from '@hugeicons/core-free-icons/FileCodeIcon'
import CpuIcon from '@hugeicons/core-free-icons/CpuIcon'
import FolderSearchIcon from '@hugeicons/core-free-icons/FolderSearchIcon'
import GitPullRequestIcon from '@hugeicons/core-free-icons/GitPullRequestIcon'
import GitPullRequestDraftIcon from '@hugeicons/core-free-icons/GitPullRequestDraftIcon'
import MinusSignIcon from '@hugeicons/core-free-icons/MinusSignIcon'
import GitPullRequestClosedIcon from '@hugeicons/core-free-icons/GitPullRequestClosedIcon'
import GitMergeIcon from '@hugeicons/core-free-icons/GitMergeIcon'
import GitCommitIcon from '@hugeicons/core-free-icons/GitCommitIcon'
import Tag01Icon from '@hugeicons/core-free-icons/Tag01Icon'
import ArrowUpDownIcon from '@hugeicons/core-free-icons/ArrowUpDownIcon'
import FilterHorizontalIcon from '@hugeicons/core-free-icons/FilterHorizontalIcon'
import Comment01Icon from '@hugeicons/core-free-icons/Comment01Icon'
import GitCompareIcon from '@hugeicons/core-free-icons/GitCompareIcon'
import TextWrapIcon from '@hugeicons/core-free-icons/TextWrapIcon'
import LeftToRightListNumberIcon from '@hugeicons/core-free-icons/LeftToRightListNumberIcon'
import SourceCodeIcon from '@hugeicons/core-free-icons/SourceCodeIcon'
import AiNetworkIcon from '@hugeicons/core-free-icons/AiNetworkIcon'
import RepeatIcon from '@hugeicons/core-free-icons/RepeatIcon'
import LinkSquare02Icon from '@hugeicons/core-free-icons/LinkSquare02Icon'
import MinusSignCircleIcon from '@hugeicons/core-free-icons/MinusSignCircleIcon'
import Moon02Icon from '@hugeicons/core-free-icons/Moon02Icon'
import Sun03Icon from '@hugeicons/core-free-icons/Sun03Icon'
import LaptopIcon from '@hugeicons/core-free-icons/LaptopIcon'
import ComputerSettingsIcon from '@hugeicons/core-free-icons/ComputerSettingsIcon'
import LanguageCircleIcon from '@hugeicons/core-free-icons/LanguageCircleIcon'
import PlugIcon from '@hugeicons/core-free-icons/PlugIcon'
import WifiDisconnected02Icon from '@hugeicons/core-free-icons/WifiDisconnected02Icon'
import ViewIcon from '@hugeicons/core-free-icons/ViewIcon'
import ViewOffSlashIcon from '@hugeicons/core-free-icons/ViewOffSlashIcon'
import MoreVerticalIcon from '@hugeicons/core-free-icons/MoreVerticalIcon'
import ArrowLeft02Icon from '@hugeicons/core-free-icons/ArrowLeft02Icon'
import ArrowRight02Icon from '@hugeicons/core-free-icons/ArrowRight02Icon'
import HandIcon from '@hugeicons/core-free-icons/HandIcon'

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'stroke'> {
  size?: number | string
  stroke?: number | string
}

export type IconComponent = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>

function createIcon(name: string, icon: IconSvgElement): IconComponent {
  const Component = forwardRef<SVGSVGElement, IconProps>(function AppIcon({ size = 18, stroke, strokeWidth, className = '', ...props }, ref) {
    return <HugeiconsIcon
      ref={ref}
      icon={icon}
      size={size}
      strokeWidth={strokeWidth === undefined ? (typeof stroke === 'number' ? stroke : 1.5) : Number(strokeWidth)}
      {...(typeof stroke === 'string' ? { stroke } : {})}
      aria-hidden={props['aria-label'] ? undefined : true}
      data-icon-library="hugeicons"
      className={`mousse-icon ${className}`.trim()}
      {...props}
    />
  })
  Component.displayName = name
  return Component
}

export const ArrowDown = /* @__PURE__ */ createIcon('ArrowDown', ArrowDown02Icon)
/** Two arrows passing each other (⇄): swaps between two views. */
export const ArrowLeftRight = /* @__PURE__ */ createIcon('ArrowLeftRight', ArrowDataTransferHorizontalIcon)
export const ChevronUp = /* @__PURE__ */ createIcon('ChevronUp', ArrowUp01Icon)
export const ClipboardList = /* @__PURE__ */ createIcon('ClipboardList', Task01Icon)
export const Copy = /* @__PURE__ */ createIcon('Copy', Copy01Icon)
export const Hammer = /* @__PURE__ */ createIcon('Hammer', HammerIcon)
export const InfinityIcon = /* @__PURE__ */ createIcon('Infinity', Infinity01Icon)
export const Image = /* @__PURE__ */ createIcon('Image', Image01Icon)
export const MoreHorizontal = /* @__PURE__ */ createIcon('MoreHorizontal', MoreHorizontalIcon)
export const MoreVertical = /* @__PURE__ */ createIcon('MoreVertical', MoreVerticalIcon)
export const ArrowLeft = /* @__PURE__ */ createIcon('ArrowLeft', ArrowLeft02Icon)
export const ArrowRight = /* @__PURE__ */ createIcon('ArrowRight', ArrowRight02Icon)
export const Hand = /* @__PURE__ */ createIcon('Hand', HandIcon)
export const LayoutGrid = /* @__PURE__ */ createIcon('LayoutGrid', GridViewIcon)
export const Paperclip = /* @__PURE__ */ createIcon('Paperclip', Attachment01Icon)
export const Pencil = /* @__PURE__ */ createIcon('Pencil', Edit02Icon)
export const Sparkles = /* @__PURE__ */ createIcon('Sparkles', SparklesIcon)
export const Star = /* @__PURE__ */ createIcon('Star', StarIcon)
/** Send now / Steer: the arrow into the running reply (the desktop's steer mark). */
export const ArrowTurnForward = /* @__PURE__ */ createIcon('ArrowTurnForward', ArrowTurnForwardIcon)
/** The desktop's Automations icon (Settings, a bot's About). */
export const Automations = /* @__PURE__ */ createIcon('Automations', WorkflowCircle03Icon)
export const Trash2 = /* @__PURE__ */ createIcon('Trash2', Delete02Icon)
export const ArrowUp = /* @__PURE__ */ createIcon('ArrowUp', ArrowUp02Icon)
export const Undo2 = /* @__PURE__ */ createIcon('Undo2', Undo02Icon)
export const Check = /* @__PURE__ */ createIcon('Check', Tick02Icon)
export const ChevronDown = /* @__PURE__ */ createIcon('ChevronDown', ArrowDown01Icon)
export const ChevronLeft = /* @__PURE__ */ createIcon('ChevronLeft', ArrowLeft01Icon)
export const ChevronRight = /* @__PURE__ */ createIcon('ChevronRight', ArrowRight01Icon)
export const CircleAlert = /* @__PURE__ */ createIcon('CircleAlert', AlertCircleIcon)
export const CircleCheck = /* @__PURE__ */ createIcon('CircleCheck', CheckmarkCircle02Icon)
export const Crown = /* @__PURE__ */ createIcon('Crown', CrownIcon)
export const Folder = /* @__PURE__ */ createIcon('Folder', Folder01Icon)
export const Info = /* @__PURE__ */ createIcon('Info', InformationCircleIcon)
export const Key = /* @__PURE__ */ createIcon('Key', Key01Icon)
export const Link2 = /* @__PURE__ */ createIcon('Link2', Link01Icon)
export const Loader2 = /* @__PURE__ */ createIcon('Loader2', Loading03Icon)
export const Lock = /* @__PURE__ */ createIcon('Lock', SquareLock01Icon)
export const UserPlus = /* @__PURE__ */ createIcon('UserPlus', UserAdd01Icon)
export const Unlock = /* @__PURE__ */ createIcon('Unlock', SquareUnlock01Icon)
export const LogOut = /* @__PURE__ */ createIcon('LogOut', Logout01Icon)
export const Mail = /* @__PURE__ */ createIcon('Mail', Mail01Icon)
export const MailOpen = /* @__PURE__ */ createIcon('MailOpen', MailOpen01Icon)
export const MessageSquare = /* @__PURE__ */ createIcon('MessageSquare', BubbleChatIcon)
export const Monitor = /* @__PURE__ */ createIcon('Monitor', ComputerIcon)
/** A computer that runs macOS, and one that runs Windows. Any other is a `Monitor`. */
export const Apple = /* @__PURE__ */ createIcon('Apple', AppleIcon)
export const Windows = /* @__PURE__ */ createIcon('Windows', WindowsNewIcon)
export const Palette = /* @__PURE__ */ createIcon('Palette', PaletteIcon)
export const Pin = /* @__PURE__ */ createIcon('Pin', PinIcon)
export const PinOff = /* @__PURE__ */ createIcon('PinOff', PinOffIcon)
export const Archive = /* @__PURE__ */ createIcon('Archive', Archive01Icon)
export const ArchiveRestore = /* @__PURE__ */ createIcon('ArchiveRestore', ArchiveRestoreIcon)
export const Plus = /* @__PURE__ */ createIcon('Plus', Add01Icon)
export const QrCode = /* @__PURE__ */ createIcon('QrCode', QrCodeIcon)
export const RefreshCw = /* @__PURE__ */ createIcon('RefreshCw', RefreshIcon)
export const Search = /* @__PURE__ */ createIcon('Search', Search01Icon)
export const Settings = /* @__PURE__ */ createIcon('Settings', Settings01Icon)
export const Smartphone = /* @__PURE__ */ createIcon('Smartphone', SmartPhone01Icon)
export const Smile = /* @__PURE__ */ createIcon('Smile', SmileIcon)
export const SmilePlus = /* @__PURE__ */ createIcon('SmilePlus', SmilePlusIcon)
export const Keyboard = /* @__PURE__ */ createIcon('Keyboard', KeyboardIcon)
export const Stop = /* @__PURE__ */ createIcon('Stop', StopIcon)
export const User = /* @__PURE__ */ createIcon('User', UserIcon)
export const Users = /* @__PURE__ */ createIcon('Users', UserMultiple02Icon)
/** An account: the person in a circle (the Settings account heading). */
export const UserCircle = /* @__PURE__ */ createIcon('UserCircle', UserCircleIcon)
export const Wrench = /* @__PURE__ */ createIcon('Wrench', Wrench01Icon)
export const X = /* @__PURE__ */ createIcon('X', Cancel01Icon)
// Sidebar (mousse/src/renderer/lib/icons.tsx names).
export const FolderKanban = /* @__PURE__ */ createIcon('FolderKanban', FolderLibraryIcon)
export const FolderPlus = /* @__PURE__ */ createIcon('FolderPlus', FolderAddIcon)
export const FolderOpen = /* @__PURE__ */ createIcon('FolderOpen', FolderOpenIcon)
export const GitBranch = /* @__PURE__ */ createIcon('GitBranch', GitBranchIcon)
export const ListTree = /* @__PURE__ */ createIcon('ListTree', Structure01Icon)
export const MessageSquarePlus = /* @__PURE__ */ createIcon('MessageSquarePlus', BubbleChatAddIcon)
export const MessagesSquare = /* @__PURE__ */ createIcon('MessagesSquare', MessageMultiple01Icon)
// Voice (dictation and read aloud).
export const Mic = /* @__PURE__ */ createIcon('Mic', Mic01Icon)
export const MicOff = /* @__PURE__ */ createIcon('MicOff', MicOff01Icon)
export const AudioWave = /* @__PURE__ */ createIcon('AudioWave', AudioWave01Icon)
export const VolumeHigh = /* @__PURE__ */ createIcon('VolumeHigh', VolumeHighIcon)
export const Download = /* @__PURE__ */ createIcon('Download', Download04Icon)
export const Square = /* @__PURE__ */ createIcon('Square', SquareIcon)
// Composer run settings (mousse/src/renderer/lib/icons.tsx names).
export const Zap = /* @__PURE__ */ createIcon('Zap', FlashIcon)
export const Wand2 = /* @__PURE__ */ createIcon('Wand2', MagicWand01Icon)
export const ShieldCheck = /* @__PURE__ */ createIcon('ShieldCheck', ShieldCheckIcon)
export const ShieldOff = /* @__PURE__ */ createIcon('ShieldOff', ShieldOffIcon)
/** Reasoning effort as signal bars (the phone app's effort icon): none, low, medium, high. */
export const SignalNone = /* @__PURE__ */ createIcon('SignalNone', SignalNo01Icon)
export const SignalLow = /* @__PURE__ */ createIcon('SignalLow', SignalLow01Icon)
export const SignalMedium = /* @__PURE__ */ createIcon('SignalMedium', SignalMedium01Icon)
export const SignalFull = /* @__PURE__ */ createIcon('SignalFull', SignalFull01Icon)

// Bots (the desktop names, from mousse/src/renderer/lib/icons.tsx).
export const AlertTriangle = /* @__PURE__ */ createIcon('AlertTriangle', Alert02Icon)
export const Bot = /* @__PURE__ */ createMascotIcon('Bot', false)
export const Clock = /* @__PURE__ */ createIcon('Clock', Clock01Icon)
export const Camera = /* @__PURE__ */ createIcon('Camera', Camera01Icon)
export const FileText = /* @__PURE__ */ createIcon('FileText', File02Icon)
export const CircleHelp = /* @__PURE__ */ createIcon('CircleHelp', HelpCircleIcon)
export const Globe = /* @__PURE__ */ createIcon('Globe', Globe02Icon)
export const PictureInPicture = /* @__PURE__ */ createIcon('PictureInPicture', PictureInPictureOnIcon)
export const Maximize = /* @__PURE__ */ createIcon('Maximize', FullScreenIcon)
export const Minimize = /* @__PURE__ */ createIcon('Minimize', MinimizeScreenIcon)
export const Pause = /* @__PURE__ */ createIcon('Pause', PauseIcon)
export const Play = /* @__PURE__ */ createIcon('Play', PlayIcon)
export const Shield = /* @__PURE__ */ createIcon('Shield', Shield01Icon)
export const Brain = /* @__PURE__ */ createIcon('Brain', Brain01Icon)
export const Bell = /* @__PURE__ */ createIcon('Bell', Notification02Icon)
export const BellOff = /* @__PURE__ */ createIcon('BellOff', NotificationOff02Icon)
export const Reply = /* @__PURE__ */ createIcon('Reply', ArrowTurnBackwardIcon)
export const Shuffle = /* @__PURE__ */ createIcon('Shuffle', ShuffleIcon)
export const Activity = /* @__PURE__ */ createIcon('Activity', Activity01Icon)
export const AppWindow = /* @__PURE__ */ createIcon('AppWindow', AppWindowIcon)
export const BookOpen = /* @__PURE__ */ createIcon('BookOpen', BookOpen01Icon)
export const BrowserTab = /* @__PURE__ */ createIcon('BrowserTab', BrowserIcon)
export const Circle = /* @__PURE__ */ createIcon('Circle', CircleIcon)
export const CircleDotDashed = /* @__PURE__ */ createIcon('CircleDotDashed', CircleDotDashedIcon)
export const CircleGauge = /* @__PURE__ */ createIcon('CircleGauge', CircleGaugeIcon)
export const Minus = /* @__PURE__ */ createIcon('Minus', MinusSignIcon)
export const CircleMinus = /* @__PURE__ */ createIcon('CircleMinus', MinusSignCircleIcon)
export const CircleX = /* @__PURE__ */ createIcon('CircleX', CancelCircleIcon)
export const Coins = /* @__PURE__ */ createIcon('Coins', Coins01Icon)
export const Cpu = /* @__PURE__ */ createIcon('Cpu', CpuIcon)
export const Eye = /* @__PURE__ */ createIcon('Eye', ViewIcon)
export const EyeOff = /* @__PURE__ */ createIcon('EyeOff', ViewOffSlashIcon)
export const FolderSearch = /* @__PURE__ */ createIcon('FolderSearch', FolderSearchIcon)
export const GitPullRequest = /* @__PURE__ */ createIcon('GitPullRequest', GitPullRequestIcon)
export const GitPullRequestDraft = /* @__PURE__ */ createIcon('GitPullRequestDraft', GitPullRequestDraftIcon)
export const GitPullRequestClosed = /* @__PURE__ */ createIcon('GitPullRequestClosed', GitPullRequestClosedIcon)
export const GitMerge = /* @__PURE__ */ createIcon('GitMerge', GitMergeIcon)
export const GitCommit = /* @__PURE__ */ createIcon('GitCommit', GitCommitIcon)
export const Tag = /* @__PURE__ */ createIcon('Tag', Tag01Icon)
export const ArrowUpDown = /* @__PURE__ */ createIcon('ArrowUpDown', ArrowUpDownIcon)
export const Filter = /* @__PURE__ */ createIcon('Filter', FilterHorizontalIcon)
export const Comment = /* @__PURE__ */ createIcon('Comment', Comment01Icon)
export const GitCompare = /* @__PURE__ */ createIcon('GitCompare', GitCompareIcon)
export const TextWrap = /* @__PURE__ */ createIcon('TextWrap', TextWrapIcon)
export const LineNumbers = /* @__PURE__ */ createIcon('LineNumbers', LeftToRightListNumberIcon)
export const SourceCode = /* @__PURE__ */ createIcon('SourceCode', SourceCodeIcon)
export const Subagent = /* @__PURE__ */ createIcon('Subagent', AiNetworkIcon)
export const Repeat = /* @__PURE__ */ createIcon('Repeat', RepeatIcon)
export const ExternalLink = /* @__PURE__ */ createIcon('ExternalLink', LinkSquare02Icon)
export const Moon = /* @__PURE__ */ createIcon('Moon', Moon02Icon)
export const Sun = /* @__PURE__ */ createIcon('Sun', Sun03Icon)
/** The theme that follows the phone's own. */
export const MonitorCog = /* @__PURE__ */ createIcon('MonitorCog', ComputerSettingsIcon)
export const Laptop = /* @__PURE__ */ createIcon('Laptop', LaptopIcon)
export const Languages = /* @__PURE__ */ createIcon('Languages', LanguageCircleIcon)
export const Plug = /* @__PURE__ */ createIcon('Plug', PlugIcon)
export const WifiOff = /* @__PURE__ */ createIcon('WifiOff', WifiDisconnected02Icon)
export const RowTodo = /* @__PURE__ */ createIcon('RowTodo', CheckListIcon)
export const Terminal = /* @__PURE__ */ createIcon('Terminal', TerminalIcon)
export const FileCode = /* @__PURE__ */ createIcon('FileCode', FileCodeIcon)
export const TerminalSquare = /* @__PURE__ */ createIcon('TerminalSquare', ComputerTerminal01Icon)
export const Share = /* @__PURE__ */ createIcon('Share', Share08Icon)
export const TextSelect = /* @__PURE__ */ createIcon('TextSelect', TextSelectionIcon)
export const SelectMessage = /* @__PURE__ */ createIcon('SelectMessage', CheckmarkSquare02Icon)

// The Mousse mascot's head, drawn to sit level with the Hugeicons set: the head and ears, scaled below, span about 21 of the 24
// units, centred, so it reads as large as the chat bubble and gauge beside it. `Bot` is the outline with two eyes;
// `BotActive` is the filled head with the eyes cut out, for a selected Bots tab. Its fill stops at the outline's
// stroke centreline, with no stroke of its own, so picking the tab does not make the head grow. The filled head is built from parts
// (head, two ears, eyes) so `cheer` can play a short happy wiggle once, the eyes turning to ^ ^ for a moment (mascotIcon.css).
const MASCOT_OUTLINE = 'M5.08 11.34A7.79 6.64 0 1 0 19.01 11.3A4.3 4.3 0 1 0 12.91 7.68A7.79 6.64 0 0 0 11.09 7.7A4.3 4.3 0 1 0 5.08 11.34Z'
const MASCOT_EYES = [8.93, 15.18]
// The paths leave room inside the 24 box; these scales grow each head about its centre so its visible box matches the
// chat bubble and gauge (about 21 of 24 units) on a real phone. The filled head stops at the outline's stroke
// centreline, so it scales more. The outline keeps its stroke weight.
const MASCOT_OUTLINE_SCALE = 1.06
const MASCOT_FILLED_SCALE = 1.15

export interface MascotIconProps extends IconProps {
  /** Plays the happy wiggle once as the icon mounts. */
  cheer?: boolean
}

function createMascotIcon(name: string, filled: boolean): ForwardRefExoticComponent<MascotIconProps & RefAttributes<SVGSVGElement>> {
  const Component = forwardRef<SVGSVGElement, MascotIconProps>(function MascotIcon({ size = 18, stroke, strokeWidth, cheer, className = '', ...props }, ref) {
    const width = strokeWidth === undefined ? (typeof stroke === 'number' ? stroke : 1.5) : Number(strokeWidth)
    const color = typeof stroke === 'string' ? stroke : 'currentColor'
    const mask = useId()
    const scale = filled ? MASCOT_FILLED_SCALE : MASCOT_OUTLINE_SCALE
    const eyes = MASCOT_EYES.map((cx) => <ellipse key={cx} className="mascot__eye" cx={cx} cy={15.1} rx={1.21} ry={2.11} />)
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden={props['aria-label'] ? undefined : true}
        data-icon-library="mousse"
        className={`mousse-icon mascot${cheer ? ' mascot--cheer' : ''} ${className}`.trim()}
        {...props}
      >
        <g transform={`translate(12 12) scale(${scale}) translate(-12 -12)`}>
        {filled ? (
          <>
            <mask id={mask} maskUnits="userSpaceOnUse" x="-4" y="-4" width="32" height="32">
              <rect x="-4" y="-4" width="32" height="32" fill="#fff" />
              <g fill="#000">{eyes}</g>
              {cheer && (
                <g className="mascot__smile" fill="none" stroke="#000" strokeWidth={1.3} strokeLinecap="round">
                  {MASCOT_EYES.map((cx) => <path key={cx} d={`M${cx - 0.85} 16.6C${cx - 0.85} 14.2 ${cx + 0.85} 14.2 ${cx + 0.85} 16.6`} />)}
                </g>
              )}
            </mask>
            <g className="mascot__body" fill={color} mask={`url(#${mask})`}>
              <circle className="mascot__ear mascot__ear--left" cx={6.79} cy={7.38} r={4.3} />
              <circle className="mascot__ear mascot__ear--right" cx={17.21} cy={7.38} r={4.3} />
              <ellipse className="mascot__head" cx={12.05} cy={14.29} rx={7.79} ry={6.64} />
            </g>
          </>
        ) : (
          <>
            <path d={MASCOT_OUTLINE} stroke={color} strokeWidth={width / scale} strokeLinejoin="round" />
            <g fill={color}>{eyes}</g>
          </>
        )}
        </g>
      </svg>
    )
  })
  Component.displayName = name
  return Component
}

export const BotActive = /* @__PURE__ */ createMascotIcon('BotActive', true)
