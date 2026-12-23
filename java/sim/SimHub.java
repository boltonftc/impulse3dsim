package sim;

import com.qualcomm.hardware.lynx.LynxModule;
import com.qualcomm.robotcore.hardware.VoltageSensor;
import org.firstinspires.ftc.robotcore.external.navigation.CurrentUnit;

// A simulated REV hub: reports its input current and the battery voltage from SimPower, like a real
// Control Hub / Expansion Hub (each real hub is also the robot's battery voltage sensor).
public class SimHub extends LynxModule implements VoltageSensor {

    private final SimPower power;

    public SimHub(String name, boolean parent, SimPower power) {
        super(name, parent);
        this.power = power;
    }

    @Override
    public double getCurrent(CurrentUnit unit) {
        double amps = isParent() ? power.controlHubAmps() : power.expansionHubAmps();
        return unit.convert(amps, CurrentUnit.AMPS);
    }

    @Override
    public double getVoltage() {
        return power.batteryVolts();
    }
}
