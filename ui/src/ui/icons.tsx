// The few icons the UI draws, made with MUI's SvgIcon from the paths of Material Design's icons and Material Symbols
// (Apache License 2.0), so the app needs no icon package. Each is decorative: aria-hidden, with the text beside it, or
// its button's name, saying what it means.
import { createSvgIcon } from '@mui/material/utils';

/** An exclamation mark in a circle: an error. */
export const ErrorIcon = createSvgIcon(
  <path d="M11 15h2v2h-2zm0-8h2v6h-2zm.99-5C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z" />,
  'Error',
);

/** An hourglass: waiting for something else. */
export const WaitingIcon = createSvgIcon(
  <path d="M6 2v6h.01L6 8.01 10 12l-4 4 .01.01H6V22h12v-5.99h-.01L18 16l-4-4 4-3.99-.01-.01H18V2zm10 14.5V20H8v-3.5l4-4zm-4-5-4-4V4h8v3.5z" />,
  'Waiting',
);

/** An exclamation mark in a triangle: a warning. */
export const WarningIcon = createSvgIcon(
  <path d="M12 5.99L19.53 19H4.47L12 5.99M12 2L1 21h22L12 2zm1 14h-2v2h2v-2zm0-6h-2v4h2v-4z" />,
  'Warning',
);

/** An i in a circle: information. */
export const InfoIcon = createSvgIcon(
  <path d="M11,9H13V7H11M12,20C7.59,20 4,16.41 4,12C4,7.59 7.59,4 12,4C16.41,4 20,7.59 20, 12C20,16.41 16.41,20 12,20M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10, 10 0 0,0 12,2M11,17H13V11H11V17Z" />,
  'Info',
);

/** A chevron that points down: a section that opens. */
export const ExpandIcon = createSvgIcon(<path d="M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z" />, 'Expand');

/** Lines of text: a container's logs. */
export const LogsIcon = createSvgIcon(<path d="M14 17H4v2h10v-2zm6-8H4v2h16V9zM4 15h16v-2H4v2zM4 5v2h16V5H4z" />, 'Logs');

/** Two sheets, one over the other: copy. */
export const CopyIcon = createSvgIcon(
  <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" />,
  'Copy',
);

/** A cross: close. */
export const CloseIcon = createSvgIcon(
  <path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />,
  'Close',
);

// Material Symbols (Outlined) are drawn in a box 960 units wide whose top is at −960: the transform fits them to
// SvgIcon's 24 units.
const symbolIcon = (d: string, name: string) =>
  createSvgIcon(<path transform="matrix(.025 0 0 .025 0 24)" d={d} />, name);

/** Four squares: the 2D map (FR-M7). */
export const GridViewIcon = symbolIcon(
  'M120-520v-320h320v320H120Zm0 400v-320h320v320H120Zm400-400v-320h320v320H520Zm0 400v-320h320v320H520ZM200-600h160v-160H200v160Zm400 0h160v-160H600v160Zm0 400h160v-160H600v160Zm-400 0h160v-160H200v160Zm400-400Zm0 240Zm-240 0Zm0-240Z',
  'GridView',
);

/** A cube in a frame: the 3D map (FR-M7). */
export const ViewInArIcon = symbolIcon(
  'M440-181 240-296q-19-11-29.5-29T200-365v-230q0-22 10.5-40t29.5-29l200-115q19-11 40-11t40 11l200 115q19 11 29.5 29t10.5 40v230q0 22-10.5 40T720-296L520-181q-19 11-40 11t-40-11Zm0-92v-184l-160-93v185l160 92Zm80 0 160-92v-185l-160 93v184ZM80-680v-120q0-33 23.5-56.5T160-880h120v80H160v120H80ZM280-80H160q-33 0-56.5-23.5T80-160v-120h80v120h120v80Zm400 0v-80h120v-120h80v120q0 33-23.5 56.5T800-80H680Zm120-600v-120H680v-80h120q33 0 56.5 23.5T880-800v120h-80ZM480-526l158-93-158-91-158 91 158 93Zm0 45Zm0-45Zm40 69Zm-80 0Z',
  'ViewInAr',
);

/** A plus: zoom in (FR-M10). */
export const AddIcon = symbolIcon('M440-440H200v-80h240v-240h80v240h240v80H520v240h-80v-240Z', 'Add');

/** A minus: zoom out (FR-M10). */
export const RemoveIcon = symbolIcon('M200-440v-80h560v80H200Z', 'Remove');

/** An arrow turning to the left: rotate left (FR-M10). */
export const RotateLeftIcon = symbolIcon(
  'M440-80q-50-5-96-24.5T256-156l56-58q29 21 61.5 34t66.5 18v82Zm80 0v-82q104-15 172-93.5T760-438q0-117-81.5-198.5T480-718h-8l64 64-56 56-160-160 160-160 56 58-62 62h6q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840-438q0 137-91 238.5T520-80ZM198-214q-32-42-51.5-88T122-398h82q5 34 18 66.5t34 61.5l-58 56Zm-76-264q6-51 25-98t51-86l58 56q-21 29-34 61.5T204-478h-82Z',
  'RotateLeft',
);

/** An arrow turning to the right: rotate right (FR-M10). */
export const RotateRightIcon = symbolIcon(
  'M522-80v-82q34-5 66.5-18t61.5-34l56 58q-42 32-88 51.5T522-80Zm-80 0Q304-98 213-199.5T122-438q0-75 28.5-140.5t77-114q48.5-48.5 114-77T482-798h6l-62-62 56-58 160 160-160 160-56-56 64-64h-8q-117 0-198.5 81.5T202-438q0 104 68 182.5T442-162v82Zm322-134-58-56q21-29 34-61.5t18-66.5h82q-5 50-24.5 96T764-214Zm76-264h-82q-5-34-18-66.5T706-606l58-56q32 39 51 86t25 98Z',
  'RotateRight',
);

/** A chevron that points up: tilt up (FR-M10). */
export const ExpandLessIcon = symbolIcon('m296-345-56-56 240-240 240 240-56 56-184-184-184 184Z', 'ExpandLess');

/** A chevron that points down: tilt down (FR-M10). */
export const ExpandMoreIcon = symbolIcon('M480-345 240-585l56-56 184 184 184-184 56 56-240 240Z', 'ExpandMore');

/** A frame's corners around a screen: reset the view (FR-M10). */
export const FitScreenIcon = symbolIcon(
  'M800-600v-120H680v-80h120q33 0 56.5 23.5T880-720v120h-80Zm-720 0v-120q0-33 23.5-56.5T160-800h120v80H160v120H80Zm600 440v-80h120v-120h80v120q0 33-23.5 56.5T800-160H680Zm-520 0q-33 0-56.5-23.5T80-240v-120h80v120h120v80H160Zm80-160v-320h480v320H240Zm80-80h320v-160H320v160Zm0 0v-160 160Z',
  'FitScreen',
);
