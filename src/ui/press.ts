import { token } from "nsh";

/** 接键盘时，焦点在哪个控件上要看得见。 */
export const FOCUS = "focus-visible:outline-2 focus-visible:outline-ring";

/** 能按的控件共有的反馈：iOS 变暗并缩小；Android 的 `press-scale` 是 1、不变暗，靠水波纹。 */
export const PRESS = `transition duration-120 active:scale-(--press-scale) ios:active:opacity-70 ${FOCUS}`;

/** Android 水波纹。放在有圆角的可点元素上，会被圆角裁住。 */
export const ripple = () => ({ ripple: { color: token("ripple") } });

/** 深色舞台上的水波纹。 */
export const stageRipple = () => ({ ripple: { color: token("stage-pressed") } });

/** 铺满图片的控件用：画在图片上面，不然会被盖住。 */
export const imageRipple = () => ({ ripple: { color: token("stage-pressed"), foreground: true } });

/** 提示条里的按钮用，它的底色和页面相反。 */
export const inverseRipple = () => ({ ripple: { color: token("inverse-ripple") } });
