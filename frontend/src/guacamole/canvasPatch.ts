/**
 * Workaround for Apache Guacamole `guacamole-common-js` 1.6.0 `Guacamole.Layer` resize bug:
 * When a non-empty layer (e.g. cursor layer or offscreen buffer during `SessionRecording.seek`
 * / `Client.importState`) is resized to 0x0, `Layer` allocates a 0x0 temporary `<canvas>` and
 * passes it to `ctx.drawImage(tmp, ...)`, which throws `InvalidStateError` per the HTML Canvas
 * 2D spec instead of being a no-op.
 */
let installed = false

export function installGuacamoleCanvasPatch(): void {
  if (installed || typeof CanvasRenderingContext2D === 'undefined') return
  installed = true

  const originalDrawImage = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = function (
    this: CanvasRenderingContext2D,
    image: CanvasImageSource,
    ...args: number[]
  ) {
    if (
      typeof HTMLCanvasElement !== 'undefined' &&
      image instanceof HTMLCanvasElement &&
      (image.width === 0 || image.height === 0)
    ) {
      return
    }
    ;(originalDrawImage as (...a: unknown[]) => void).call(this, image, ...args)
  } as typeof CanvasRenderingContext2D.prototype.drawImage
}
