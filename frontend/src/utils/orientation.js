/**
 * Sensor mounting convention for the 3D attitude model.
 *
 * The payload carries only roll/pitch/tilt — no raw accelerometer/gyroscope
 * axes, no mount metadata — so the frame cannot be inferred from telemetry.
 * It is therefore declared once, here:
 *
 *   SENSOR AXES  +X = platform nose (forward)
 *                +Y = platform left
 *                +Z = up, out of the PCB (sensor normal)   → right-handed
 *   ROTATION     roll  about the sensor X axis
 *                pitch about the sensor Y axis (applied after roll)
 *
 * If the board is mounted differently, change the basis below and nothing
 * else: the scene geometry is authored in this same sensor frame.
 */

import { Matrix4, Quaternion, Vector3 } from 'three'

export const MOUNT = {
  x: '+X → nose (forward)',
  y: '+Y → left',
  z: '+Z → up (sensor normal)',
  order: 'roll ‖ X → pitch ‖ Y',
}

export const TILT_FORMULA = 'tilt = acos(cos roll · cos pitch)'

export const degToRad = (deg) => (Number(deg) * Math.PI) / 180

/** Images of the sensor basis vectors in the three.js world (Y up, camera on +Z). */
export const SENSOR_AXES = {
  x: new Vector3(0, 0, -1),
  y: new Vector3(-1, 0, 0),
  z: new Vector3(0, 1, 0),
}

const MOUNT_MATRIX = new Matrix4().makeBasis(SENSOR_AXES.x, SENSOR_AXES.y, SENSOR_AXES.z)
const MOUNT_QUATERNION = new Quaternion().setFromRotationMatrix(MOUNT_MATRIX)

const ROLL_AXIS = new Vector3(1, 0, 0)
const PITCH_AXIS = new Vector3(0, 1, 0)

const rollQuaternion = new Quaternion()
const pitchQuaternion = new Quaternion()
const tiltQuaternion = new Quaternion()

/**
 * Target world orientation: mount · pitch · roll.
 * Roll is applied about sensor X and pitch about sensor Y (intrinsic order).
 */
export function makeTiltQuaternion(rollDeg, pitchDeg) {
  rollQuaternion.setFromAxisAngle(ROLL_AXIS, degToRad(rollDeg || 0))
  pitchQuaternion.setFromAxisAngle(PITCH_AXIS, degToRad(pitchDeg || 0))
  tiltQuaternion.copy(pitchQuaternion).multiply(rollQuaternion)
  return new Quaternion().copy(MOUNT_QUATERNION).multiply(tiltQuaternion)
}

/** Combined tilt implied by a roll/pitch pair, in degrees. */
export function combinedTiltDeg(rollDeg, pitchDeg) {
  const cosRoll = Math.cos(degToRad(rollDeg || 0))
  const cosPitch = Math.cos(degToRad(pitchDeg || 0))
  return (Math.acos(Math.min(1, Math.max(-1, cosRoll * cosPitch))) * 180) / Math.PI
}
