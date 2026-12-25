import androidBack from "../../assets/icons/arrow-left.svg";
import iosBack from "../../assets/icons/chevron-left.svg";
import androidMore from "../../assets/icons/ellipsis-vertical.svg";
import iosMore from "../../assets/icons/ellipsis.svg";
import androidShare from "../../assets/icons/share-2.svg";
import iosShare from "../../assets/icons/share.svg";
import { ANDROID } from "../theme";

// 两端习惯画法不同的图标
export const backIcon = ANDROID ? androidBack : iosBack;
export const moreIcon = ANDROID ? androidMore : iosMore;
export const shareIcon = ANDROID ? androidShare : iosShare;
