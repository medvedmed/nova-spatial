export interface VRRemoteFrame {
  /** True while the VR remote is the active pointer source */
  active: boolean;
  /** True if any Bluetooth gamepad or remote input has been seen */
  connected: boolean;
  /** Friendly device label for HUD */
  deviceName: string | null;
  /** Normalized eye-space cursor position [0..1, 0..1] */
  x: number;
  y: number;
  /** True while primary trigger / OK / A button is held */
  isPrimaryDown: boolean;
  /** Rising edge of primary button */
  primaryJustPressed: boolean;
  /** Rising edge of Back / B button */
  backJustPressed: boolean;
  /** Rising edge of Recenter / Menu / X button */
  recenterJustPressed: boolean;
  /** Rising edge of VR Split toggle / Y button */
  toggleStereoJustPressed: boolean;
  /** True if the user moved the joystick or pressed a button this frame */
  hadInputThisFrame: boolean;
}

const STICK_DEADZONE = 0.16;
const CURSOR_SPEED = 0.68; // normalized viewport units per second

/**
 * Universal VR SHINECON / Bluetooth Remote Controller for iPhone Safari.
 *
 * Supports ALL 3 iOS Bluetooth remote modes automatically:
 * 1. Gamepad Mode (@+B / MFi / HID Gamepad via Web Gamepad API)
 * 2. Keyboard / Media Mode (@+A / @+C arrow keys, WASD, Enter/Space, Escape/Backspace)
 * 3. iOS Mouse / AssistiveTouch Pointer Mode (pointerType === 'mouse', mirrored to both VR eyes)
 */
export class VRRemoteController {
  private x = 0.5;
  private y = 0.5;
  private active = false;
  private connected = false;
  private deviceName: string | null = null;

  private keysDown = new Set<string>();
  private keyPrimaryDown = false;
  private prevPrimaryDown = false;
  private prevBackDown = false;
  private prevRecenterDown = false;
  private prevStereoDown = false;

  private pendingBack = false;
  private pendingRecenter = false;
  private pendingStereo = false;
  private pendingMouseMove = false;
  private mouseClientX = 0;
  private mouseClientY = 0;
  private mousePrimaryDown = false;

  private onConnectCb?: (name: string) => void;
  private attached = false;

  constructor(onConnect?: (name: string) => void) {
    this.onConnectCb = onConnect;
  }

  public attach(): void {
    if (this.attached || typeof window === 'undefined') return;
    this.attached = true;

    window.addEventListener('gamepadconnected', this.handleGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.handleGamepadDisconnected);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('pointermove', this.handleMousePointerMove);
    window.addEventListener('pointerdown', this.handleMousePointerDown);
    window.addEventListener('pointerup', this.handleMousePointerUp);

    // Check if a gamepad was already connected before mount
    const pads = navigator.getGamepads?.() ?? [];
    for (const pad of pads) {
      if (pad && pad.connected) {
        this.markConnected(pad.id || 'VR Remote');
        break;
      }
    }
  }

  public detach(): void {
    if (!this.attached || typeof window === 'undefined') return;
    this.attached = false;

    window.removeEventListener('gamepadconnected', this.handleGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.handleGamepadDisconnected);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('pointermove', this.handleMousePointerMove);
    window.removeEventListener('pointerdown', this.handleMousePointerDown);
    window.removeEventListener('pointerup', this.handleMousePointerUp);
  }

  public setInactive(): void {
    this.active = false;
  }

  private markConnected(name: string): void {
    const clean =
      name.length > 26 ? `${name.slice(0, 24).trim()}…` : name || 'VR Remote';
    const wasConnected = this.connected;
    this.connected = true;
    this.deviceName = clean;
    if (!wasConnected) {
      this.onConnectCb?.(clean);
    }
  }

  private handleGamepadConnected = (e: GamepadEvent): void => {
    this.markConnected(e.gamepad.id || 'VR SHINECON Remote');
    this.active = true;
  };

  private handleGamepadDisconnected = (): void => {
    const pads = navigator.getGamepads?.() ?? [];
    const stillAny = Array.from(pads).some((p) => p && p.connected);
    if (!stillAny) {
      this.connected = false;
      this.deviceName = null;
      this.active = false;
    }
  };

  private isTypingInTextInput(): boolean {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const k = e.key;
    // Let real typing inside an input work normally (except Escape to close)
    if (this.isTypingInTextInput() && k !== 'Escape') {
      return;
    }

    if (
      k === 'ArrowUp' ||
      k === 'ArrowDown' ||
      k === 'ArrowLeft' ||
      k === 'ArrowRight'
    ) {
      e.preventDefault();
      this.keysDown.add(k);
      this.markConnected('VR Bluetooth Remote');
      this.active = true;
      return;
    }

    if (k === 'Enter' || k === ' ' || k === 'AudioVolumeUp') {
      e.preventDefault();
      this.keyPrimaryDown = true;
      this.markConnected('VR Bluetooth Remote');
      this.active = true;
      return;
    }

    if (k === 'Escape' || k === 'Backspace' || k === 'AudioVolumeDown') {
      e.preventDefault();
      this.pendingBack = true;
      this.markConnected('VR Bluetooth Remote');
      this.active = true;
      return;
    }

    if (k === 'r' || k === 'R' || k === 'c' || k === 'C') {
      this.pendingRecenter = true;
      this.active = true;
      return;
    }

    if (k === 'v' || k === 'V') {
      this.pendingStereo = true;
      this.active = true;
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    const k = e.key;
    this.keysDown.delete(k);
    if (k === 'Enter' || k === ' ' || k === 'AudioVolumeUp') {
      this.keyPrimaryDown = false;
    }
  };

  private handleMousePointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    this.mouseClientX = e.clientX;
    this.mouseClientY = e.clientY;
    this.pendingMouseMove = true;
  };

  private handleMousePointerDown = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    this.mouseClientX = e.clientX;
    this.mouseClientY = e.clientY;
    this.mousePrimaryDown = true;
    this.pendingMouseMove = true;
  };

  private handleMousePointerUp = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    this.mousePrimaryDown = false;
  };

  public update(
    dtSec: number,
    eyeW: number,
    viewportH: number,
    stereoMode: boolean
  ): VRRemoteFrame {
    let moveX = 0;
    let moveY = 0;
    let padPrimaryDown = false;
    let padBackDown = false;
    let padRecenterDown = false;
    let padStereoDown = false;
    let hadInputThisFrame = false;

    // 1. Poll Web Gamepad API (VR SHINECON @+B / Game Mode)
    const pads = navigator.getGamepads?.() ?? [];
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      if (!this.connected) {
        this.markConnected(pad.id || 'VR SHINECON Remote');
      }

      // Primary stick (axes 0,1) or secondary stick (axes 2,3)
      let ax = pad.axes[0] ?? 0;
      let ay = pad.axes[1] ?? 0;
      if (Math.hypot(ax, ay) < STICK_DEADZONE && pad.axes.length >= 4) {
        ax = pad.axes[2] ?? 0;
        ay = pad.axes[3] ?? 0;
      }

      const mag = Math.hypot(ax, ay);
      if (mag > STICK_DEADZONE) {
        const scaled = (mag - STICK_DEADZONE) / (1 - STICK_DEADZONE);
        // Smooth nonlinear curve: fine precision for small tilts, brisk travel at full tilt
        const curve = scaled * (0.45 + 0.55 * scaled);
        moveX += (ax / mag) * curve;
        moveY += (ay / mag) * curve;
      }

      // D-pad fallback (buttons 12=Up, 13=Down, 14=Left, 15=Right)
      if (pad.buttons[12]?.pressed) moveY -= 0.85;
      if (pad.buttons[13]?.pressed) moveY += 0.85;
      if (pad.buttons[14]?.pressed) moveX -= 0.85;
      if (pad.buttons[15]?.pressed) moveX += 0.85;

      // Action buttons across VR SHINECON / generic iOS HID gamepads:
      // Primary click/grab: A(0), LT(6), RT(7), L3(10), R3(11)
      if (
        pad.buttons[0]?.pressed ||
        pad.buttons[6]?.pressed ||
        pad.buttons[7]?.pressed ||
        pad.buttons[10]?.pressed ||
        pad.buttons[11]?.pressed
      ) {
        padPrimaryDown = true;
      }

      // Back: B(1) or LB(4)
      if (pad.buttons[1]?.pressed || pad.buttons[4]?.pressed) {
        padBackDown = true;
      }

      // Recenter: X(2), Select(8), Start(9)
      if (
        pad.buttons[2]?.pressed ||
        pad.buttons[8]?.pressed ||
        pad.buttons[9]?.pressed
      ) {
        padRecenterDown = true;
      }

      // Toggle VR Split-Screen: Y(3) or RB(5)
      if (pad.buttons[3]?.pressed || pad.buttons[5]?.pressed) {
        padStereoDown = true;
      }
      break;
    }

    // 2. Poll Bluetooth Keyboard Arrow keys (@+A / @+C modes)
    if (this.keysDown.has('ArrowLeft')) moveX -= 0.85;
    if (this.keysDown.has('ArrowRight')) moveX += 0.85;
    if (this.keysDown.has('ArrowUp')) moveY -= 0.85;
    if (this.keysDown.has('ArrowDown')) moveY += 0.85;

    if (Math.abs(moveX) > 0.01 || Math.abs(moveY) > 0.01) {
      const clampedDt = Math.min(0.05, Math.max(0.004, dtSec));
      this.x = Math.max(0.01, Math.min(0.99, this.x + moveX * CURSOR_SPEED * clampedDt));
      this.y = Math.max(0.01, Math.min(0.99, this.y + moveY * CURSOR_SPEED * clampedDt));
      this.active = true;
      hadInputThisFrame = true;
    }

    // 3. Mirror iOS Bluetooth Mouse / AssistiveTouch pointer in VR Split-Screen
    if (this.pendingMouseMove && stereoMode && eyeW > 0 && viewportH > 0) {
      this.pendingMouseMove = false;
      const localX =
        this.mouseClientX >= eyeW
          ? this.mouseClientX - eyeW
          : this.mouseClientX;
      this.x = Math.max(0.01, Math.min(0.99, localX / eyeW));
      this.y = Math.max(0.01, Math.min(0.99, this.mouseClientY / viewportH));
      this.active = true;
      hadInputThisFrame = true;
    } else {
      this.pendingMouseMove = false;
    }

    const isPrimaryDown =
      padPrimaryDown ||
      this.keyPrimaryDown ||
      (stereoMode && this.mousePrimaryDown);

    const primaryJustPressed = isPrimaryDown && !this.prevPrimaryDown;
    const backJustPressed =
      (padBackDown && !this.prevBackDown) || this.pendingBack;
    const recenterJustPressed =
      (padRecenterDown && !this.prevRecenterDown) || this.pendingRecenter;
    const toggleStereoJustPressed =
      (padStereoDown && !this.prevStereoDown) || this.pendingStereo;

    this.prevPrimaryDown = isPrimaryDown;
    this.prevBackDown = padBackDown;
    this.prevRecenterDown = padRecenterDown;
    this.prevStereoDown = padStereoDown;
    this.pendingBack = false;
    this.pendingRecenter = false;
    this.pendingStereo = false;

    if (
      isPrimaryDown ||
      primaryJustPressed ||
      backJustPressed ||
      recenterJustPressed ||
      toggleStereoJustPressed
    ) {
      this.active = true;
      hadInputThisFrame = true;
    }

    return {
      active: this.active,
      connected: this.connected,
      deviceName: this.deviceName,
      x: this.x,
      y: this.y,
      isPrimaryDown,
      primaryJustPressed,
      backJustPressed,
      recenterJustPressed,
      toggleStereoJustPressed,
      hadInputThisFrame,
    };
  }
}
