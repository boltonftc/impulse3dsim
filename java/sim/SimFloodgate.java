package sim;

import com.qualcomm.robotcore.hardware.AnalogInput;

// A simulated goBILDA Floodgate current-sense output on an analog port: 0-3.3 V, 24.24 A per volt,
// reading the whole robot's battery current from SimPower.
public class SimFloodgate extends AnalogInput {

    private final SimPower power;

    public SimFloodgate(String name, SimPower power) {
        super(name);
        this.power = power;
    }

    @Override
    public double getVoltage() {
        return power.floodgateVolts();
    }
}
