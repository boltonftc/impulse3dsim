package sim;

// Battery + motor current model behind the simulated REV hubs, battery voltage sensor and goBILDA
// Floodgate (PowerLogger / brownout lessons). An OBSERVER: the robot's motion still comes from the
// physics; this works out what the motors would draw to produce that motion.
//
// Each drive wheel is a DC motor (goBILDA 5203: 1.30 ohm, 9.2 A stall at 12 V) spinning a wheel that
// grips the tile only so hard. Its own speed changes with motor force minus grip, and grip depends on
// how much faster the wheel spins than the ground under it (slip). The constants were fit to logs from
// a real 312 RPM mecanum robot (launches, reversals, spins, a wall push): about 1.3 A RMS error.
//
// The drive speed tuning slider acts as the gear ratio (1.5x speed = 1/1.5 wheel torque), so a 24T:16T
// "468" drive draws more current pushing and reversing, like the real thing.
public class SimPower {

    // ---- fitted to real robot logs (312 RPM goBILDA 5203, 104 mm mecanum, 2026-12-23) ----
    private static final double R_MOTOR = 1.30;          // ohm: 12 V / 9.2 A stall
    private static final double W0_IN_S = 65.3;          // wheel surface free speed at 12 V, 1.0x drive speed
    private static final double ALPHA = 626.0;           // wheel accel per amp of net force, in/s^2/A (rotor+wheel inertia)
    private static final double I_GRIP = 3.81;           // A per motor the tile can take before the wheel slips
    private static final double SLIP_SOFT = 9.66;        // in/s of slip to reach full grip
    private static final double K_TURN_IN = 65.3 / 4.67; // wheel in/s per rad/s of spin (sim mecanum geometry)
    private static final double BASE_A = 0.39;           // hubs, servos, sensors at rest
    private static final double FLY_STALL = 0.564, FLY_RUN = 0.658, INTAKE_A = 1.15, FEEDER_A = 0.5;
    private static final double WIRING_OHM = 0.020;      // switch, wires, connectors, Floodgate (pack IR is the setting)
    private static final double OCV_FULL = 12.9;         // rested, charged 12 V NiMH
    private static final double PACK_AH = 3.0;
    private static final double FLOODGATE_A_PER_V = 24.24;
    // ---- brownout: a REV hub resets when its input stays below ~7 V ----
    public static final double BROWNOUT_V = 7.0;
    private static final double BROWNOUT_HOLD_S = 1.5;
    private static final int SUBSTEPS = 16;

    private final double[] wheel = new double[4];        // FL FR BL BR surface speed, in/s
    private double usedAh = 0;
    private double brownoutLeft = 0;
    private int lowTicks = 0;
    private final java.util.Random rnd = new java.util.Random(7);

    // published values (sampler thread writes, OpMode thread reads)
    private volatile double chAmps = BASE_A / 2, ehAmps = BASE_A / 2, volts = OCV_FULL;
    private volatile boolean brownedOut = false;
    private volatile int brownouts = 0;

    public double controlHubAmps()   { return noisy(chAmps); }
    public double expansionHubAmps() { return noisy(ehAmps); }
    public double batteryVolts()     { return volts; }
    /** Modeled drive wheel surface speed (0 FL, 1 FR, 2 BL, 3 BR), in/s, forward = +. */
    public double wheelInPerSec(int i) { return wheel[i]; }
    public double totalAmps()        { return chAmps + ehAmps; }
    public double floodgateVolts()   { return Math.max(0, Math.min(3.3, noisy(chAmps + ehAmps) / FLOODGATE_A_PER_V)); }
    public boolean isBrownedOut()    { return brownedOut; }
    public int brownoutCount()       { return brownouts; }

    private double noisy(double a) { return Math.max(0, a + rnd.nextGaussian() * 0.02); }

    /**
     * Advance one sampler tick.
     * @param p        drive powers FL FR BL BR as the motors see them (forward = +)
     * @param fwdIn    ground-truth robot-frame forward speed, in/s
     * @param rightIn  ground-truth robot-frame strafe-right speed, in/s
     * @param cwRad    ground-truth spin, rad/s clockwise (right trigger = +)
     * @param gear     drive speed tuning (1.0 = ideal 312 RPM; 1.5 = 24T:16T)
     * @param packMohm battery internal resistance from the charger, milliohm
     */
    public void update(double dt, double[] p, double fwdIn, double rightIn, double cwRad,
                       double shooterPow, double shooterRpm, double intakePow, double feederPow,
                       double gear, double packMohm) {
        if (dt <= 0) return;
        gear = Math.max(0.3, gear);
        double rBat = packMohm / 1000.0 + WIRING_OHM;
        double ocv = OCV_FULL - 0.8 * Math.min(1.0, usedAh / PACK_AH);
        double w0 = W0_IN_S * gear, alpha = ALPHA * gear, grip = I_GRIP * gear;
        double t = K_TURN_IN * cwRad;
        double[] g = { fwdIn + rightIn + t, fwdIn - rightIn - t, fwdIn - rightIn + t, fwdIn + rightIn - t };

        boolean out = brownoutLeft > 0;
        double[] pw = new double[4];
        for (int i = 0; i < 4; i++) pw[i] = out ? 0 : p[i];
        double fly = out ? 0 : Math.max(0, Math.min(1, shooterPow));
        double other = BASE_A + (out ? 0 : INTAKE_A * Math.min(1, Math.abs(intakePow)) + FEEDER_A * Math.min(1, Math.abs(feederPow)));

        double h = dt / SUBSTEPS, v = volts, sumDrive = 0, sumFly = 0, sumV = 0;
        for (int k = 0; k < SUBSTEPS; k++) {
            // battery current from each H-bridge = power x motor current; solve the battery sag with the
            // previous substep's voltage (stable: R_bat x 4 / R_motor < 1)
            double drive = 0;
            for (int i = 0; i < 4; i++) {
                double im = (pw[i] * v - 12.0 * wheel[i] / w0) / R_MOTOR;
                double ig = grip * Math.tanh((wheel[i] - g[i]) / SLIP_SOFT);
                wheel[i] += h * alpha * (im - ig);
                drive += pw[i] * im;
            }
            double imFly = (fly * v - 12.0 * shooterRpm / 6000.0) / R_MOTOR;
            double flyA = fly > 0.01 ? Math.max(0, fly * imFly) * FLY_STALL + FLY_RUN * Math.min(1.3, shooterRpm / 3150.0) : 0;
            drive = Math.max(drive, -2.0);           // a little regen when braking, never a big charge
            v = ocv - rBat * (drive + flyA + other);
            sumDrive += drive; sumFly += flyA; sumV += v;
        }
        double driveA = sumDrive / SUBSTEPS, flyA = sumFly / SUBSTEPS;
        double vAvg = sumV / SUBSTEPS;
        usedAh += Math.max(0, driveA + flyA + other) * dt / 3600.0;

        // hubs: the drive motors are on the Control Hub, mechanisms on the Expansion Hub
        chAmps = Math.max(0, driveA) + BASE_A / 2;
        ehAmps = flyA + (other - BASE_A) + BASE_A / 2;
        volts = vAvg;

        if (brownoutLeft > 0) {
            brownoutLeft -= dt;
            if (brownoutLeft <= 0) { brownoutLeft = 0; brownedOut = false; }
        } else if (vAvg < BROWNOUT_V) {
            if (++lowTicks >= 2) {                   // ~30 ms below 7 V: the hub resets
                brownoutLeft = BROWNOUT_HOLD_S; brownedOut = true; brownouts++; lowTicks = 0;
                for (int i = 0; i < 4; i++) wheel[i] = g[i];
            }
        } else {
            lowTicks = 0;
        }
    }
}
