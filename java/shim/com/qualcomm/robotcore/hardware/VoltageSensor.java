package com.qualcomm.robotcore.hardware;

// Battery voltage sensor, as in the real FTC SDK. On a Control Hub each REV hub exposes one, found
// with hardwareMap.getAll(VoltageSensor.class). The sim's two simulated hubs (sim.SimHub) report the
// modeled battery voltage, which sags with motor current (Settings > robot tuning > battery health).
public interface VoltageSensor extends HardwareDevice {
    double getVoltage();
}
