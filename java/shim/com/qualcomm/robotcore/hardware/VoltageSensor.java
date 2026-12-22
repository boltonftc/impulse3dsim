package com.qualcomm.robotcore.hardware;

// Battery voltage sensor, as in the real FTC SDK. On a Control Hub each REV hub exposes one, found
// with hardwareMap.getAll(VoltageSensor.class). The sim registers none, so getAll(...) returns an
// empty list and student code should treat "no voltage sensor" as "not on a real robot".
public interface VoltageSensor extends HardwareDevice {
    double getVoltage();
}
