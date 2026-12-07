/**
 * Three.js attitude model (vanilla, no framework wrappers).
 *
 * Geometry is authored in the sensor frame documented in utils/orientation.js
 * — local +X is the nose, +Y is left, +Z is the sensor normal — and the mount
 * quaternion maps that frame into the Y-up scene. The platform quaternion is
 * slerped toward the target each frame, so 1 Hz telemetry still looks smooth.
 */

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { makeTiltQuaternion, SENSOR_AXES } from '../utils/orientation.js'

const PRESETS = {
  iso: [4.3, 3.15, 5.3],
  top: [0.02, 6.6, 0.02],
  front: [0, 1.15, 6.4],
}

function roundedRectShape(width, height, radius) {
  const w = width / 2
  const h = height / 2
  const r = Math.min(radius, w, h)
  const shape = new THREE.Shape()
  shape.moveTo(-w + r, -h)
  shape.lineTo(w - r, -h)
  shape.quadraticCurveTo(w, -h, w, -h + r)
  shape.lineTo(w, h - r)
  shape.quadraticCurveTo(w, h, w - r, h)
  shape.lineTo(-w + r, h)
  shape.quadraticCurveTo(-w, h, -w, h - r)
  shape.lineTo(-w, -h + r)
  shape.quadraticCurveTo(-w, -h, -w + r, -h)
  return shape
}

/** Rounded plate authored in the sensor XY plane, thickness along +Z. */
function plate(width, height, thickness, radius, material) {
  const geometry = new THREE.ExtrudeGeometry(roundedRectShape(width, height, radius), {
    depth: thickness,
    bevelEnabled: true,
    bevelSize: 0.012,
    bevelThickness: 0.012,
    bevelSegments: 2,
    curveSegments: 8,
  })
  geometry.translate(0, 0, -thickness / 2)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

const cylinderZ = (radiusTop, radiusBottom, height, material, segments = 24) => {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments)
  geometry.rotateX(Math.PI / 2) // align the axis with sensor +Z
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}
export class TiltModel {
  constructor(container) {
    this.container = container
    this.disposed = false
    this.roll = 0
    this.pitch = 0
    this.alarm = false
    this.autoRotate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.target = makeTiltQuaternion(0, 0)
    this.current = new THREE.Quaternion().copy(this.target)
    this.lastTime = performance.now()
    this.preset = 'iso'
    this.showAxes = true
    this.showLevel = true

    this.fallback = this.renderFallback()
    if (!this.createScene()) return
    this.observeResize()
    this.loop = this.loop.bind(this)
    this.frame = requestAnimationFrame(this.loop)
  }

  renderFallback() {
    const fallback = document.createElement('div')
    fallback.className = 'model-fallback'
    fallback.innerHTML = `<div><p class="label">WebGL unavailable</p><p class="small muted" style="max-width:32ch;line-height:1.6">The 3D attitude model needs WebGL. Numeric roll, pitch and tilt stay live in the readouts.</p></div>`
    return fallback
  }

  createScene() {
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
    } catch (error) {
      this.container.appendChild(this.fallback)
      return false
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.domElement.setAttribute('aria-label', 'Interactive 3D model of the tilt sensor platform')
    this.container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100)
    this.camera.position.set(...PRESETS.iso)
    this.scene.add(this.camera)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enablePan = false
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 4.2
    this.controls.maxDistance = 9.5
    this.controls.minPolarAngle = 0.08
    this.controls.maxPolarAngle = Math.PI * 0.47
    this.controls.target.set(0, 0.1, 0)
    this.controls.autoRotateSpeed = 0.18
    this.controls.autoRotate = this.autoRotate

    this.buildLights()
    this.buildGround()
    this.buildPlatform()
    return true
  }

  buildLights() {
    const ambient = new THREE.AmbientLight(0xffffff, 0.62)
    const hemisphere = new THREE.HemisphereLight(0xfff7ea, 0xe6ddcf, 1.15)
    const key = new THREE.DirectionalLight(0xffffff, 2.1)
    key.position.set(4.2, 6.4, 3.4)
    key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    key.shadow.camera.near = 1
    key.shadow.camera.far = 20
    const rim = new THREE.PointLight(0xe2571a, 4.2, 14)
    rim.position.set(-4.2, 2.2, -3.2)
    const under = new THREE.PointLight(0xf0a01a, 2.4, 10)
    under.position.set(1.4, 0.6, 4.2)
    this.underLight = under
    this.scene.add(ambient, hemisphere, key, rim, under)
  }

  buildGround() {
    this.groundGroup = new THREE.Group()
    const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: 0.32 }))
    shadowPlane.rotation.x = -Math.PI / 2
    shadowPlane.position.y = -0.02
    shadowPlane.receiveShadow = true

    const grid = new THREE.GridHelper(3.8, 19, 0xb7a98f, 0xdcd3c3)
    grid.position.y = -0.015

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.7, 1.735, 64),
      new THREE.MeshBasicMaterial({ color: 0xc4b69f, transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
    )
    ring.rotation.x = -Math.PI / 2

    // Ideal (level) footprint of the platform: deviation becomes visible.
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(2.72, 0.02, 2.08))
    this.levelFootprint = new THREE.LineSegments(edges, new THREE.LineDashedMaterial({ color: 0xe2571a, transparent: true, opacity: 0.5, dashSize: 0.08, gapSize: 0.06 }))
    this.levelFootprint.computeLineDistances?.()
    this.levelFootprint.position.y = 0.01

    this.groundGroup.add(shadowPlane, grid, ring, this.levelFootprint)
    this.scene.add(this.groundGroup)
  }

  buildPlatform() {
    this.platform = new THREE.Group()
    this.platform.quaternion.copy(this.current)
    this.platform.position.set(0, 0.16, 0)

    const bodyMaterial = new THREE.MeshStandardMaterial({ color: 0xf2ebde, metalness: 0.3, roughness: 0.62, emissive: 0x000000, emissiveIntensity: 0 })
    this.bodyMaterial = bodyMaterial
    const pcbMaterial = new THREE.MeshStandardMaterial({ color: 0x1f6f4a, metalness: 0.25, roughness: 0.55 })
    const metalMaterial = new THREE.MeshStandardMaterial({ color: 0xa9a196, metalness: 0.8, roughness: 0.34 })
    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x6c6156, metalness: 0.7, roughness: 0.36 })
    const blackMaterial = new THREE.MeshStandardMaterial({ color: 0x2f2a24, metalness: 0.4, roughness: 0.5 })
    const goldMaterial = new THREE.MeshStandardMaterial({ color: 0xc5a45b, metalness: 0.88, roughness: 0.2 })
    const traceMaterial = new THREE.MeshBasicMaterial({ color: 0x14684a, transparent: true, opacity: 0.55 })
    const accentMaterial = new THREE.MeshBasicMaterial({ color: 0xe2571a })
    this.accentMaterials = [accentMaterial]

    // base puck under the tilting plate
    const puck = cylinderZ(1.52, 1.6, 0.2, new THREE.MeshStandardMaterial({ color: 0xd9cfbe, metalness: 0.5, roughness: 0.45 }), 72)
    puck.position.z = -0.26
    this.platform.add(puck)

    this.edgeRing = new THREE.Mesh(new THREE.TorusGeometry(1.48, 0.024, 8, 96), new THREE.MeshBasicMaterial({ color: 0xe2571a, transparent: true, opacity: 0.95 }))
    this.edgeRing.position.z = -0.13
    this.platform.add(this.edgeRing)

    const platter = plate(2.72, 2.08, 0.18, 0.1, bodyMaterial)
    this.platform.add(platter)

    const pcb = plate(2.25, 1.65, 0.045, 0.07, pcbMaterial)
    pcb.position.z = 0.115
    this.platform.add(pcb)

    for (const [index, y] of [-0.67, -0.45, -0.23, 0, 0.23, 0.45, 0.67].entries()) {
      const trace = new THREE.Mesh(new THREE.BoxGeometry(index % 2 === 0 ? 1.78 : 1.3, 0.012, 0.009), traceMaterial)
      trace.position.set(0, y, 0.15)
      this.platform.add(trace)
    }
    for (const x of [-0.8, 0.8]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.012, 1.2, 0.009), traceMaterial)
      rail.position.set(x, 0, 0.15)
      this.platform.add(rail)
    }

    // ESP32-S3 module (rear-left)
    const esp = plate(0.92, 0.62, 0.12, 0.04, darkMetal)
    esp.position.set(-0.62, 0.3, 0.2)
    this.platform.add(esp)
    const shield = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 0.02), blackMaterial)
    shield.position.set(-0.62, 0.3, 0.275)
    this.platform.add(shield)

    // MPU6050 breakout (front, the measured platform)
    const imu = plate(0.74, 0.58, 0.1, 0.04, new THREE.MeshStandardMaterial({ color: 0x2c3d33, metalness: 0.4, roughness: 0.45 }))
    imu.position.set(0.42, -0.32, 0.2)
    this.platform.add(imu)
    const die = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.04), new THREE.MeshStandardMaterial({ color: 0x1c1c1c, metalness: 0.55, roughness: 0.3 }))
    die.position.set(0.42, -0.32, 0.262)
    this.platform.add(die)
    const dot = cylinderZ(0.022, 0.022, 0.008, accentMaterial, 12)
    dot.position.set(0.52, -0.22, 0.285)
    this.platform.add(dot)
    for (const x of [-0.19, -0.11, -0.03, 0.05, 0.13, 0.21]) {
      for (const y of [0.36, -0.36]) {
        const pin = cylinderZ(0.022, 0.022, 0.16, goldMaterial, 10)
        pin.position.set(0.42 + x, -0.32 + y, 0.25)
        this.platform.add(pin)
      }
    }

    // nose marker (+X) and left marker (+Y)
    const noseStem = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.01), accentMaterial)
    noseStem.position.set(0.78, 0, 0.2)
    this.platform.add(noseStem)
    const noseCone = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.24, 3), accentMaterial)
    noseCone.rotation.set(Math.PI / 2, 0, -Math.PI / 2)
    noseCone.position.set(0.98, 0, 0.2)
    this.platform.add(noseCone)
    const leftBar = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.01), new THREE.MeshBasicMaterial({ color: 0x15803d }))
    leftBar.position.set(0, 0.87, 0.2)
    this.platform.add(leftBar)

    // connectors
    const sd = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.4, 0.07), metalMaterial)
    sd.position.set(-1.16, -0.42, 0.16)
    sd.castShadow = true
    this.platform.add(sd)
    const usb = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.06), new THREE.MeshStandardMaterial({ color: 0xb9b3a8, metalness: 0.85, roughness: 0.28 }))
    usb.position.set(-1.34, 0.42, 0.16)
    usb.castShadow = true
    this.platform.add(usb)

    // standoffs
    for (const x of [-1.14, 1.14]) {
      for (const y of [-0.84, 0.84]) {
        const post = cylinderZ(0.085, 0.095, 0.36, metalMaterial, 24)
        post.position.set(x, y, -0.02)
        this.platform.add(post)
        const cap = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.015, 8, 24), new THREE.MeshStandardMaterial({ color: 0xcfc9bd, metalness: 0.85, roughness: 0.26 }))
        cap.position.set(x, y, 0.17)
        this.platform.add(cap)
      }
    }

    // harness leaving the rear edge (−X)
    const cable = cylinderZ(0.05, 0.05, 0.5, new THREE.MeshStandardMaterial({ color: 0x4a443c, metalness: 0.2, roughness: 0.7 }), 18)
    cable.rotation.set(0, Math.PI / 2, 0)
    cable.position.set(-1.66, 0, 0.02)
    this.platform.add(cable)
    const plug = cylinderZ(0.062, 0.062, 0.07, new THREE.MeshStandardMaterial({ color: 0x776d61, metalness: 0.55, roughness: 0.38 }), 18)
    plug.rotation.set(0, Math.PI / 2, 0)
    plug.position.set(-1.94, 0, 0.02)
    this.platform.add(plug)

    this.axesGroup = this.buildSensorAxes()
    this.platform.add(this.axesGroup)
    this.scene.add(this.platform)

    this.target = makeTiltQuaternion(0, 0)
    this.current.copy(this.target)
    this.platform.quaternion.copy(this.current)
  }

  buildSensorAxes() {
    const group = new THREE.Group()
    const arrows = [
      [SENSOR_AXES.x, 0xb91c1c],
      [SENSOR_AXES.y, 0x15803d],
      [SENSOR_AXES.z, 0x0e7490],
    ]
    for (const [direction, color] of arrows) {
      const material = new THREE.MeshBasicMaterial({ color })
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.16, 12), material)
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction)
      cone.position.copy(direction).multiplyScalar(1.1)
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.1, 8), material)
      shaft.quaternion.copy(cone.quaternion)
      shaft.position.copy(direction).multiplyScalar(0.55)
      group.add(cone, shaft)
    }
    return group
  }

  observeResize() {
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(this.container)
    this.resize()
  }

  resize() {
    if (!this.renderer) return
    const width = this.container.clientWidth || 600
    const height = this.container.clientHeight || 400
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / Math.max(1, height)
    this.camera.updateProjectionMatrix()
  }

  setAttitude({ roll = 0, pitch = 0, alarm = false }) {
    this.roll = Number(roll) || 0
    this.pitch = Number(pitch) || 0
    this.alarm = Boolean(alarm)
    this.target = makeTiltQuaternion(this.roll, this.pitch)
    if (!this.renderer) {
      this.container.innerHTML = ''
      this.container.appendChild(this.fallback)
      return
    }
    const accent = this.alarm ? 0xb91c1c : 0xe2571a
    this.bodyMaterial.color.setHex(this.alarm ? 0xf0cfc7 : 0xf2ebde)
    this.bodyMaterial.emissive.setHex(this.alarm ? 0x4a1512 : 0x000000)
    this.bodyMaterial.emissiveIntensity = this.alarm ? 0.35 : 0
    this.edgeRing.material.color.setHex(accent)
    this.underLight.color.setHex(this.alarm ? 0xb91c1c : 0xf0a01a)
    this.underLight.intensity = this.alarm ? 3.6 : 2.4
  }

  setPreset(name) {
    const position = PRESETS[name]
    if (!position || !this.camera) return
    this.preset = name
    this.camera.position.set(...position)
    this.controls.target.set(0, 0.1, 0)
    this.controls.update()
  }

  setAutoRotate(enabled) {
    this.autoRotate = enabled
    if (this.controls) this.controls.autoRotate = enabled
    if (this.controls && !enabled) this.controls.update()
  }

  setShowAxes(visible) {
    this.showAxes = visible
    if (this.axesGroup) this.axesGroup.visible = visible
  }

  setShowLevel(visible) {
    this.showLevel = visible
    if (this.groundGroup) this.groundGroup.visible = visible
  }

  loop(now) {
    if (this.disposed) return
    const delta = Math.min(0.05, (now - this.lastTime) / 1000)
    this.lastTime = now
    const alpha = 1 - Math.exp(-delta * 6)
    this.current.slerp(this.target, alpha)
    if (this.platform) this.platform.quaternion.copy(this.current)
    if (this.controls) {
      this.controls.autoRotate = this.autoRotate && !this.alarm
      this.controls.update()
    }
    this.renderer.render(this.scene, this.camera)
    this.frame = requestAnimationFrame(this.loop)
  }

  destroy() {
    this.disposed = true
    cancelAnimationFrame(this.frame)
    this.resizeObserver?.disconnect()
    this.controls?.dispose()
    this.scene?.traverse((node) => {
      node.geometry?.dispose?.()
      if (Array.isArray(node.material)) node.material.forEach((material) => material.dispose())
      else node.material?.dispose?.()
    })
    this.renderer?.dispose()
    this.renderer?.domElement?.remove()
    this.container.innerHTML = ''
  }
}
