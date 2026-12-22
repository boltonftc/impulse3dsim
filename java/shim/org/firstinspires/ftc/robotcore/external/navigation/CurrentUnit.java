package org.firstinspires.ftc.robotcore.external.navigation;

// Unit for electrical current, as in the real FTC SDK. Used by LynxModule.getCurrent(...) and
// DcMotorEx.getCurrent(...) on a real Control Hub. Pure value type -- identical behavior in the sim.
public enum CurrentUnit {
    AMPS(1.0),
    MILLIAMPS(1000.0);

    private final double perAmp;

    CurrentUnit(double perAmp) {
        this.perAmp = perAmp;
    }

    public double convert(double value, CurrentUnit from) {
        return value / from.perAmp * perAmp;
    }

    public double toAmps(double value) {
        return value / perAmp;
    }

    public double toMilliAmps(double value) {
        return value / perAmp * 1000.0;
    }
}
