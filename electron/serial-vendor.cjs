// USB vendors of flight-controller virtual COM ports (STM32, AT32, CP210x, CH34x, FTDI).
const FC_VENDORS = new Set(['0483', '2e3c', '10c4', '1a86', '0403'])

/**
 * Vendor id (4 hex digits) of the raw device record given to setDevicePermissionHandler, '' when unknown.
 * macOS records carry vendor_id. Windows records have only device_instance_id: «USB\VID_0483&PID_5740\…»
 * or «FTDIBUS\VID_0403+PID_6001+…».
 */
function deviceVendor(device) {
  const raw = device?.vendor_id ?? device?.vendorId
  if (raw != null) return Number(raw).toString(16).padStart(4, '0')
  return (/VID_([0-9A-F]{4})/i.exec(device?.device_instance_id ?? '')?.[1] ?? '').toLowerCase()
}

const serialAllowed = (details) => details.deviceType === 'serial' && FC_VENDORS.has(deviceVendor(details.device))

module.exports = { FC_VENDORS, deviceVendor, serialAllowed }
