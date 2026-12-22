package com.qualcomm.robotcore.hardware;

// Analog input port (0-3.3 V), as in the real FTC SDK -- e.g. a potentiometer or the goBILDA
// Floodgate's current-sense output. On a Control Hub, hardwareMap.get(AnalogInput.class, "name")
// returns the configured port. The sim registers no analog inputs, so that call throws
// IllegalArgumentException like any unconfigured device; this class exists so code that uses
// analog inputs compiles and runs unchanged in the sim.
public class AnalogInput implements HardwareDevice {

    private final String name;

    public AnalogInput(String name) {
        this.name = name;
    }

    public double getVoltage() {
        return 0.0;
    }

    public double getMaxVoltage() {
        return 3.3;
    }

    @Override
    public String getDeviceName() {
        return name;
    }

    @Override
    public String getConnectionInfo() {
        return "sim";
    }

    @Override
    public int getVersion() {
        return 1;
    }

    @Override
    public void close() {
        // no-op in the simulator
    }
}
