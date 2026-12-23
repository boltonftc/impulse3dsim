package com.qualcomm.hardware.lynx;

import com.qualcomm.robotcore.hardware.HardwareDevice;
import org.firstinspires.ftc.robotcore.external.navigation.CurrentUnit;

// A REV hub (Control Hub's built-in hub or an Expansion Hub), as in the real FTC SDK. On a robot,
// hardwareMap.getAll(LynxModule.class) lists the hubs so code can read each hub's total input current
// or set bulk-read caching. The sim registers a simulated Control Hub and Expansion Hub (sim.SimHub)
// whose getCurrent() comes from the sim's battery/motor power model; bulk caching is a no-op there.
public class LynxModule implements HardwareDevice {

    public enum BulkCachingMode { OFF, AUTO, MANUAL }

    private final String name;
    private final boolean parent;

    public LynxModule(String name, boolean parent) {
        this.name = name;
        this.parent = parent;
    }

    /** Total current drawn through this hub's 12 V input (0 in the sim). */
    public double getCurrent(CurrentUnit unit) {
        return 0.0;
    }

    /** True for the hub the Robot Controller talks to directly (the Control Hub's built-in hub). */
    public boolean isParent() {
        return parent;
    }

    public void setBulkCachingMode(BulkCachingMode mode) {
        // no-op in the simulator
    }

    public void clearBulkCache() {
        // no-op in the simulator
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
